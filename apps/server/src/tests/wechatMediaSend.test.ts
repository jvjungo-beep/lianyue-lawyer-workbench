import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { sendFile } from '../wechatChannel/ilinkClient.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-media-send-test-'));
const filePath = path.join(tmpRoot, '法院收费通知书.pdf');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
fs.writeFileSync(filePath, PDF);

let server: http.Server;
let baseUrl = '';
let uploadRequests: Array<Record<string, unknown>> = [];
let fileMessages: Array<Record<string, unknown>> = [];
let cdnBodies: Buffer[] = [];
let cdnUrls: string[] = [];
let cdnAttempts = 0;
let getUploadResponse: () => Record<string, unknown>;
let handleCdn: (res: http.ServerResponse) => void;

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

before(async () => {
  server = http.createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      if (req.url === '/ilink/bot/getuploadurl') {
        uploadRequests.push(JSON.parse(body.toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(getUploadResponse()));
        return;
      }
      if (req.url === '/ilink/bot/sendmessage') {
        fileMessages.push(JSON.parse(body.toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ret: 0 }));
        return;
      }
      if (req.url?.startsWith('/cdn')) {
        cdnAttempts += 1;
        cdnUrls.push(req.url);
        cdnBodies.push(body);
        handleCdn(res);
        return;
      }
      res.writeHead(404).end();
    })().catch((error) => {
      res.writeHead(500, { 'x-error-message': error instanceof Error ? error.message : String(error) }).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

beforeEach(() => {
  uploadRequests = [];
  fileMessages = [];
  cdnBodies = [];
  cdnUrls = [];
  cdnAttempts = 0;
  getUploadResponse = () => ({ upload_full_url: `${baseUrl}/cdn/full` });
  handleCdn = (res) => {
    res.writeHead(200, { 'x-encrypted-param': 'download-signed' });
    res.end();
  };
});

after(() => {
  server.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function params() {
  return {
    baseUrl,
    botToken: 'test-token',
    to: 'wx-user',
    filePath,
    contextToken: 'context-token',
    cdnBaseUrl: `${baseUrl}/cdn`,
    clientId: 'stable-file-message-id',
    uploadTimeoutMs: 1000
  };
}

test('PDF 按协议加密上传并发送 file_item，支持 upload_param 构造 CDN URL', async () => {
  getUploadResponse = () => ({ upload_param: 'upload signed/参数' });

  const result = await sendFile(params());
  assert.deepEqual(result, { messageId: 'stable-file-message-id', filekey: result.filekey });
  assert.match(result.filekey, /^[0-9a-f]{32}$/);
  assert.equal(uploadRequests.length, 1);
  const upload = uploadRequests[0];
  assert.equal(upload.filekey, result.filekey);
  assert.equal(upload.media_type, 3);
  assert.equal(upload.to_user_id, 'wx-user');
  assert.equal(upload.rawsize, PDF.byteLength);
  assert.equal(upload.rawfilemd5, crypto.createHash('md5').update(PDF).digest('hex'));
  assert.equal(upload.no_need_thumb, true);
  assert.equal(upload.filesize, Math.floor(PDF.byteLength / 16 + 1) * 16);
  const aeskey = String(upload.aeskey);
  assert.match(aeskey, /^[0-9a-f]{32}$/);

  assert.equal(cdnAttempts, 1);
  const cdnQuery = new URL(cdnUrls[0], baseUrl).searchParams;
  assert.equal(cdnQuery.get('encrypted_query_param'), 'upload signed/参数');
  assert.equal(cdnQuery.get('filekey'), result.filekey);
  const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from(aeskey, 'hex'), null);
  assert.deepEqual(Buffer.concat([decipher.update(cdnBodies[0]), decipher.final()]), PDF);

  assert.equal(fileMessages.length, 1);
  const message = fileMessages[0].msg as Record<string, unknown>;
  assert.equal(message.client_id, 'stable-file-message-id');
  assert.equal(message.to_user_id, 'wx-user');
  assert.equal(message.context_token, 'context-token');
  const item = (message.item_list as Array<Record<string, unknown>>)[0];
  assert.equal(item.type, 4);
  const fileItem = item.file_item as Record<string, unknown>;
  assert.equal(fileItem.file_name, '法院收费通知书.pdf');
  assert.equal(fileItem.len, String(PDF.byteLength));
  assert.deepEqual(fileItem.media, {
    encrypt_query_param: 'download-signed',
    aes_key: Buffer.from(aeskey, 'utf8').toString('base64'),
    encrypt_type: 1
  });
});

test('upload_full_url 优先于 upload_param', async () => {
  getUploadResponse = () => ({
    upload_full_url: `${baseUrl}/cdn/from-full-url`,
    upload_param: 'must-not-be-used'
  });
  await sendFile(params());
  assert.equal(cdnAttempts, 1);
  assert.equal(new URL(cdnUrls[0], baseUrl).pathname, '/cdn/from-full-url');
  assert.equal(uploadRequests.length, 1);
  assert.equal(fileMessages.length, 1);
});

test('CDN 临时失败可重试，成功后发送一份附件', async () => {
  handleCdn = (res) => {
    if (cdnAttempts === 1) {
      res.writeHead(503, { 'x-error-message': 'temporary' }).end();
      return;
    }
    res.writeHead(200, { 'x-encrypted-param': 'after-retry' }).end();
  };
  await sendFile(params());
  assert.equal(cdnAttempts, 2);
  assert.equal(cdnBodies.length, 2);
  assert.equal(cdnBodies[0].equals(cdnBodies[1]), true, '重试必须复用同一密文');
  assert.equal(fileMessages.length, 1);
});

test('CDN 4xx 立即失败，不重复上传也不发文件消息', async () => {
  handleCdn = (res) => res.writeHead(403, { 'x-error-message': 'forbidden' }).end();
  await assert.rejects(sendFile(params()), /CDN 上传被拒绝：forbidden/);
  assert.equal(cdnAttempts, 1);
  assert.equal(fileMessages.length, 0);
});

test('CDN 成功但缺少下载参数时明确失败，不产生文件消息', async () => {
  handleCdn = (res) => res.writeHead(200).end();
  await assert.rejects(sendFile(params()), /缺少 x-encrypted-param/);
  assert.equal(cdnAttempts, 3);
  assert.equal(fileMessages.length, 0);
});

test('文件消息返回非零 ret 时不返回成功', async () => {
  const failing = http.createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      if (req.url === '/ilink/bot/getuploadurl') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ upload_full_url: `${baseUrl}/cdn/message-fails` }));
        return;
      }
      if (req.url === '/ilink/bot/sendmessage') {
        assert.ok(body.byteLength > 0);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ret: 1001, errmsg: 'media rejected' }));
        return;
      }
      res.writeHead(404).end();
    })();
  });
  await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve));
  const address = failing.address();
  const failingBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  try {
    await assert.rejects(sendFile({ ...params(), baseUrl: failingBase }), /文件发送失败 ret=1001 media rejected/);
  } finally {
    failing.close();
  }
  assert.equal(fileMessages.length, 0);
});

test('非普通文件和空文件在调用 iLink 前拒绝', async () => {
  await assert.rejects(sendFile({ ...params(), filePath: tmpRoot }), /不是普通文件/);
  const empty = path.join(tmpRoot, 'empty.pdf');
  fs.writeFileSync(empty, '');
  await assert.rejects(sendFile({ ...params(), filePath: empty }), /空文件/);
  assert.equal(uploadRequests.length, 0);
  assert.equal(cdnAttempts, 0);
  assert.equal(fileMessages.length, 0);
});
