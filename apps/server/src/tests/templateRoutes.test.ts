import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { zipSync, strToU8 } from 'fflate';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'ly7-template-routes-'));
process.env.CASE_STORAGE_ROOT = root;
const { registerTemplateCenter } = await import('../modules/drafting/templateRoutes.js');
const app = Fastify();
await app.register(multipart);
registerTemplateCenter(app);

function upload(content: string) {
  const boundary = '----module7-template-test';
  const data = Buffer.from(
    zipSync({
      'word/document.xml': strToU8(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${content}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    }),
  );
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.docx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`,
    ),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

function post(docType: string, content: string) {
  const boundary = '----module7-template-test';
  return app.inject({
    method: 'POST',
    url: `/api/drafting/templates?category=测试&docType=${encodeURIComponent(docType)}`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: upload(content),
  });
}

test('模板导入路由接受严格枚举 docType 并返回已确认类型', async () => {
  const response = await post('withdraw', '确认类型【　】');
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().docType, 'withdraw');
  const list = await app.inject({ method: 'GET', url: '/api/drafting/templates' });
  assert.equal(list.json()[0].docType, 'withdraw');
});

test('模板导入路由拒绝非枚举 docType', async () => {
  const response = await post('Preserve', '非法类型【　】');
  assert.equal(response.statusCode, 400);
});

test('直接 Word API 同样拒绝多角色槽位整段 parties 替换', async () => {
  for (const text of ['原告：【　】被告：【　】', '原告：【　】及被告：【　】']) {
    const installed = await post('other', text);
    assert.equal(installed.statusCode, 200);
    const id = installed.json().id;
    const response = await app.inject({
      method: 'POST',
      url: `/api/drafting/templates/${id}/word`,
      payload: { values: ['甲', '乙'], parties: { '0': ['甲', '甲二'] } },
    });
    assert.equal(response.statusCode, 400, text);
  }
});
