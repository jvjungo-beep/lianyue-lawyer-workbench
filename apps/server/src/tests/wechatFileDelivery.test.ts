import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-file-delivery-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { handleWechatCommand, confirmArchive } = await import('../wechatChannel/commandAdapter.js');
const { handleWechatIncomingMessage } = await import('../wechatChannel/service.js');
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
  server = http.createServer((req, res) => {
    if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html lang="zh-CN"><body>法院平台首页</body></html>');
      return;
    }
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
    }
  });
  assert.match(result.text, /已下载 exportDzfpwjEwm\.pdf/);
  assert.equal(result.pendingArchive?.fileName, 'exportDzfpwjEwm.pdf');
  assert.ok(result.pendingArchive && fs.existsSync(result.pendingArchive.filePath));
  assert.match(result.text, /打开或另存到案卷/);
});

test('全国法院短信走专用 PDF 通道，多份文书自动保留且不调用通用网页下载', async () => {
  const url = 'https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=Q1&sdbh=S1&sdsin=K1';
  const result = await handleWechatCommand(`/归档 ${url}`, {
    confirmArchive: true,
    courtDownloader: async (link) => {
      assert.deepEqual({ qdbh: link.qdbh, sdbh: link.sdbh, sdsin: link.sdsin }, { qdbh: 'Q1', sdbh: 'S1', sdsin: 'K1' });
      return {
        files: [
          { filename: '法庭调查通知（二审诉中）.pdf', mimetype: 'application/pdf', buffer: PDF },
          { filename: '法庭调查通知（二审诉中）.pdf', mimetype: 'application/pdf', buffer: PDF }
        ],
        failures: ['《第三份文书》下载失败']
      };
    },
    downloader: async () => { throw new Error('法院短信不得走通用网页下载'); }
  });
  assert.equal(result.pendingArchive, undefined);
  assert.equal(result.pendingArchiveBatch, undefined, '法院短信自动保留，不再要求回复确认');
  assert.equal(result.downloadedFiles?.length, 2);
  assert.equal(result.deferredIntakes?.length, 2);
  assert.equal(new Set(result.downloadedFiles?.map((item) => item.fileName)).size, 2, '同名文书也必须分别保留');
  assert.equal(result.deferredIntakes?.every((item) => item.trackDecision && item.batchId), true);
  assert.match(result.text, /自动下载并保留 2 份 PDF/);
  assert.match(result.text, /第三份文书/);
  assert.doesNotMatch(result.text, /zxfw\.bin/);
  for (const downloaded of result.downloadedFiles || []) {
    assert.match(downloaded.fileName, /\.pdf$/);
    assert.equal(fs.readFileSync(downloaded.filePath).subarray(0, 5).toString('latin1'), '%PDF-');
  }
});

test('通用下载与确认保留都拦截 HTML，不再生成或接收网页 bin 附件', async () => {
  const result = await handleWechatCommand(`/归档 ${baseUrl}/html`, { confirmArchive: true });
  assert.match(result.text, /HTML 网页/);
  assert.match(result.text, /未生成 \.bin/);
  assert.equal(result.pendingArchive, undefined);

  const filePath = path.join(tmpRoot, 'legacy-zxfw.bin');
  fs.writeFileSync(filePath, '<!DOCTYPE html><html>平台首页</html>');
  assert.throws(
    () => confirmArchive({ fileName: 'zxfw.bin', filePath, url: 'https://zxfw.court.gov.cn/zxfw/' }),
    /HTML 网页/
  );
  assert.ok(fs.existsSync(filePath), '拦截确认不得删除原始排查文件');
});

test('法院多份 PDF 整批确认登记，历史 HTML 暂存件确认时明确拒绝', async () => {
  const incoming = path.join(wechatInboxDir(), 'incoming');
  fs.mkdirSync(incoming, { recursive: true });
  const first = path.join(incoming, 'court-1.pdf');
  const second = path.join(incoming, 'court-2.pdf');
  fs.writeFileSync(first, PDF);
  fs.writeFileSync(second, PDF);
  const initial = readState();
  initial.pendingArchives = {};
  initial.pendingArchiveBatches = {};
  initial.downloadedFiles = [];
  writeState(initial);
  const credentials = {
    botToken: 'test-only', ilinkBotId: 'bot-test', baseUrl: 'http://127.0.0.1:1',
    ilinkUserId: 'bot-user', boundAt: '2026-12-02T00:00:00.000Z'
  };
  const message = (text: string, id: number) => ({
    message_id: id,
    from_user_id: 'wx-court-batch',
    message_type: 1,
    item_list: [{ type: 1, text_item: { text } }]
  });
  const pending = [first, second].map((filePath, index) => ({
    fileName: `court-${index + 1}.pdf`, filePath, url: 'https://zxfw.court.gov.cn/zxfw/', size: PDF.length
  }));
  await handleWechatIncomingMessage(message('法院短信', 9201), credentials, {
    sendText: async () => undefined,
    handleCommand: async () => ({ text: '已下载 2 份 PDF', pendingArchiveBatch: pending })
  });
  assert.equal(readState().pendingArchiveBatches['wx-court-batch']?.length, 2);
  const confirmed = await handleWechatIncomingMessage(message('确认', 9202), credentials, {
    sendText: async () => undefined,
    handleCommand: async () => { throw new Error('确认整批时不得重新执行下载'); }
  });
  assert.match(confirmed?.resultText || '', /已保留 2 份法院 PDF/);
  assert.equal(readState().pendingArchiveBatches['wx-court-batch'], undefined);
  assert.deepEqual(readState().downloadedFiles.map((item) => item.fileName), ['court-1.pdf', 'court-2.pdf']);
  assert.ok(readState().downloadedFiles.every((item) => fs.readFileSync(item.filePath).subarray(0, 5).toString('latin1') === '%PDF-'));

  const htmlPath = path.join(incoming, 'old-zxfw.bin');
  fs.writeFileSync(htmlPath, '<!DOCTYPE html><html>旧错误暂存</html>');
  const next = readState();
  next.pendingArchives = {
    'wx-court-batch': { fileName: 'zxfw.bin', filePath: htmlPath, url: 'https://zxfw.court.gov.cn/zxfw/', size: 40 }
  };
  next.downloadedFiles = [];
  writeState(next);
  const rejected = await handleWechatIncomingMessage(message('确认', 9203), credentials, {
    sendText: async () => undefined
  });
  assert.match(rejected?.resultText || '', /确认保留失败：暂存内容是 HTML 网页/);
  assert.equal(readState().downloadedFiles.length, 0);
  assert.ok(readState().pendingArchives['wx-court-batch']);
  assert.ok(fs.existsSync(htmlPath));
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
