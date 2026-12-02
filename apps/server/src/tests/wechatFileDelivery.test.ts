import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-file-delivery-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');
const { readState, writeState, wechatInboxDir } = await import('../wechatChannel/store.js');
const {
  previewWechatFile,
  reconcileWechatFiles,
  resolveWechatFile
} = await import('../wechatChannel/fileDelivery.js');

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
let server: http.Server;
let baseUrl = '';

before(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(PDF);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

after(() => {
  server?.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('下载链接无扩展名时按 PDF 魔数补 .pdf', async () => {
  const result = await handleWechatCommand(`/归档 ${baseUrl}/exportDzfpwjEwm?Wj=abc`, {
    confirmArchive: true,
    sender: { fromUserId: 'wx-file-test' },
    teamTodoGateway: {
      resolveWechatUser: () => ({ personKey: 'person-file-test', name: '测试成员' }),
      getTeamTodoOverview: async () => ({}),
      createTeamTodo: async () => ({})
    },
    summarizer: async () => '发票号码：MOCK'
  });
  assert.match(result.text, /已下载 exportDzfpwjEwm\.pdf/);
  assert.equal(result.pendingArchive?.fileName, 'exportDzfpwjEwm.pdf');
  assert.ok(result.pendingArchive && fs.existsSync(result.pendingArchive.filePath));
  assert.match(result.text, /打开或另存到案卷/);
});

test('预览返回 PDF 内容，路径白名单拒绝暂存区外的文件', () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'sample.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.downloadedFiles = [
    {
      id: 'file-1',
      fileName: 'sample.pdf',
      filePath: abs,
      size: PDF.length,
      downloadedAt: new Date().toISOString(),
      sourceUrl: ''
    },
    {
      id: 'evil',
      fileName: 'passwd',
      filePath: '/etc/passwd',
      size: 1,
      downloadedAt: new Date().toISOString(),
      sourceUrl: ''
    }
  ];
  writeState(state);

  const preview = previewWechatFile('file-1');
  assert.equal(preview.mimeType, 'application/pdf');
  assert.equal(preview.fileName, 'sample.pdf');
  assert.equal(preview.buffer.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.throws(() => resolveWechatFile('evil'), /不在微信暂存区/);
  assert.throws(() => previewWechatFile('missing-id'), /文件不存在/);
});

test('历史无扩展名下载文件补扩展名并补登记', () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const legacy = path.join(dir, '1796172466349-exportDzfpwjEwm');
  fs.writeFileSync(legacy, PDF);
  reconcileWechatFiles();
  const state = readState();
  const found = state.downloadedFiles.find((item) => item.fileName === '1796172466349-exportDzfpwjEwm.pdf');
  assert.ok(found, '历史文件应补登记为 .pdf');
  assert.ok(fs.existsSync(found!.filePath));
  assert.ok(!fs.existsSync(legacy), '原无扩展名文件应已 rename');
});
