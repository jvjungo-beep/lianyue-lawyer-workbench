import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { SendFileParams } from '../wechatChannel/ilinkClient.js';
import { createHash } from 'node:crypto';
import { makeFileLink } from './helpers/winCompat.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-file-delivery-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { handleWechatCommand, confirmArchive } = await import('../wechatChannel/commandAdapter.js');
const { handleWechatIncomingMessage, processWechatUpdateBatch, courtDeliveryIntentId } = await import('../wechatChannel/service.js');
const { readState, writeState, wechatInboxDir } = await import('../wechatChannel/store.js');
const { listWechatConversations } = await import('../wechatChannel/conversation.js');
const {
  createWechatDeliveryPreview,
  executeWechatDelivery,
  findWechatDeliveryForFile,
  getAuthorizedWechatDeliveryByOperationId,
  previewWechatFile,
  reconcileWechatFiles,
  resolveWechatFile
} = await import('../wechatChannel/fileDelivery.js');
const {
  getWechatCourtDelivery,
  saveWechatCourtDelivery
} = await import('../wechatChannel/deliveryStore.js');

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

  const outside = path.join(tmpRoot, 'outside-secret.pdf');
  const linked = path.join(dir, 'linked-secret.pdf');
  fs.writeFileSync(outside, PDF);
  makeFileLink(outside, linked);
  const linkedState = readState();
  linkedState.downloadedFiles.push({
    id: 'linked-secret', fileName: 'linked-secret.pdf', filePath: linked,
    size: PDF.length, downloadedAt: new Date().toISOString(), sourceUrl: ''
  });
  writeState(linkedState);
  assert.throws(() => resolveWechatFile('linked-secret'), /已不存在|不在微信暂存区/);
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

function testCredentials() {
  return {
    botToken: 'test-only', ilinkBotId: 'bot-test', baseUrl: 'http://127.0.0.1:1',
    ilinkUserId: 'bot-user', boundAt: '2026-12-02T00:00:00.000Z'
  };
}

function textMessage(text: string, id: number, from: string) {
  return {
    message_id: id,
    from_user_id: from,
    message_type: 1,
    context_token: `ctx-${id}`,
    item_list: [{ type: 1, text_item: { text } }]
  };
}

test('present 附件真实发送后才记 fileDelivered，并留下独立附件 sent 审计', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'present-success.pdf');
  fs.writeFileSync(abs, PDF);
  const sentTexts: string[] = [];
  const media: SendFileParams[] = [];
  const outcome = await handleWechatIncomingMessage(
    textMessage('把 PDF 发到这个窗口', 9301, 'wx-present-success'),
    testCredentials(),
    {
      sendText: async (params) => { sentTexts.push(params.text); },
      handleCommand: async () => ({
        text: '模型补充说明',
        presentedFiles: [{ path: abs, description: '法院原件' }]
      }),
      sendFile: async (params) => {
        media.push(params);
        return { messageId: 'media-success-1', filekey: 'file-key-1' };
      }
    }
  );
  assert.equal(outcome?.delivered, true, '最终文字回执成功');
  assert.equal(outcome?.fileDelivered, true, '附件状态来自真实文件发送');
  assert.equal(outcome?.fileDeliveryError, undefined);
  assert.match(outcome?.resultText || '', /1\/1 份成功/);
  assert.match(outcome?.resultText || '', /media-success-1/);
  assert.match(outcome?.resultText || '', /模型补充说明/);
  assert.equal(media.length, 1);
  assert.equal(media[0].filePath, abs);
  assert.equal(media[0].to, 'wx-present-success');
  assert.equal(media[0].contextToken, 'ctx-9301');
  assert.equal(sentTexts.length, 2, '受理提示与最终文字仍分别发送');
  const audit = listWechatConversations(Number.MAX_SAFE_INTEGER, '[附件]').entries;
  assert.ok(audit.some((entry) => entry.sender === 'wx-present-success' && entry.text === '[附件] present-success.pdf' && entry.status === 'sent'));
});

test('附件部分失败时明确报失败，不保留模型的假成功文字', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  const first = path.join(dir, 'partial-1.pdf');
  const second = path.join(dir, 'partial-2.pdf');
  fs.writeFileSync(first, PDF);
  fs.writeFileSync(second, PDF);
  const sentTexts: string[] = [];
  let attempts = 0;
  const outcome = await handleWechatIncomingMessage(
    textMessage('发送两份 PDF', 9302, 'wx-present-partial'),
    testCredentials(),
    {
      sendText: async (params) => { sentTexts.push(params.text); },
      handleCommand: async () => ({
        text: '模型错误宣称：两份均已发送',
        presentedFiles: [{ path: first }, { path: second }]
      }),
      sendFile: async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('模拟 CDN 拒绝');
        return { messageId: 'media-partial-1', filekey: 'file-key-partial' };
      }
    }
  );
  assert.equal(attempts, 2);
  assert.equal(outcome?.delivered, true, '失败说明文字成功送达');
  assert.equal(outcome?.fileDelivered, false);
  assert.match(outcome?.fileDeliveryError || '', /partial-2\.pdf：模拟 CDN 拒绝/);
  assert.match(outcome?.resultText || '', /1\/2 份成功/);
  assert.match(outcome?.resultText || '', /partial-2\.pdf：附件发送失败/);
  assert.doesNotMatch(outcome?.resultText || '', /模型错误宣称/);
  const audit = listWechatConversations(Number.MAX_SAFE_INTEGER, '[附件]').entries;
  assert.ok(audit.some((entry) => entry.sender === 'wx-present-partial' && entry.text === '[附件] partial-1.pdf' && entry.status === 'sent'));
  assert.ok(audit.some((entry) => entry.sender === 'wx-present-partial' && entry.text === '[附件] partial-2.pdf' && entry.status === 'failed' && entry.error?.includes('模拟 CDN 拒绝')));
});

test('最终文字重放只补文字，不重复执行指令或重发已成功附件', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  const abs = path.join(dir, 'replay-file.pdf');
  fs.writeFileSync(abs, PDF);
  let commandCalls = 0;
  let mediaCalls = 0;
  let finalTextAttempts = 0;
  const message = textMessage('发送需要重放文字的 PDF', 9401, 'wx-present-replay');
  const update = { msgs: [message], getUpdatesBuf: 'buf-media-replay' };
  const options = {
    handleCommand: async () => {
      commandCalls += 1;
      return { text: '文件已准备好', presentedFiles: [{ path: abs }] };
    },
    sendFile: async () => {
      mediaCalls += 1;
      return { messageId: 'media-replay-1', filekey: 'file-key-replay' };
    },
    sendText: async (params: { text: string }) => {
      if (!params.text.includes('微信附件实际发送结果')) return;
      finalTextAttempts += 1;
      if (finalTextAttempts === 1) throw new Error('模拟最终文字网络中断');
    }
  };
  await assert.rejects(processWechatUpdateBatch(update, testCredentials(), options), /最终文字网络中断/);
  assert.equal(commandCalls, 1);
  assert.equal(mediaCalls, 1);
  await processWechatUpdateBatch(update, testCredentials(), options);
  assert.equal(commandCalls, 1, '重放不重新执行 Agent');
  assert.equal(mediaCalls, 1, '重放不重复发附件');
  assert.equal(finalTextAttempts, 2, '只补发最终文字');
  const stored = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as {
    results: Record<string, { fromUserId: string; delivered: boolean; fileDelivered?: boolean }>;
  };
  const record = Object.values(stored.results).find((item) => item.fromUserId === 'wx-present-replay');
  assert.equal(record?.delivered, true);
  assert.equal(record?.fileDelivered, true);
});

test('发送原件只回到已核实的文件来源会话，失败不返回成功', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'manual-original.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  state.lastFromUserId = 'wx-other-user';
  state.downloadedFiles = [{
    id: 'manual-original', fileName: 'manual-original.pdf', filePath: abs, size: PDF.length,
    downloadedAt: new Date().toISOString(), sourceUrl: '', fromUserId: 'wx-original-owner',
    sourceStatus: 'verified', sourceMessageId: '9100', sourceContextToken: 'ctx-9100', sourceBindingEpoch: 1,
    sha256: createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
  }];
  writeState(state);
  const media: SendFileParams[] = [];
  const deps = {
    sendFile: async (params: SendFileParams) => {
      media.push(params);
      return { messageId: 'manual-media-1', filekey: 'manual-file-key' };
    }
  };
  const preview = await createWechatDeliveryPreview('manual-original', 'original', deps);
  assert.equal(preview.ok, true);
  assert.equal(preview.plan?.to, 'wx-original-owner');
  assert.equal(media.length, 0, '确认前不得发送');
  const sent = await executeWechatDelivery(
    'manual-original',
    'original',
    { planId: preview.plan!.planId, operationId: 'op-manual-original', confirmed: true },
    deps
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.receipt?.messageId, 'manual-media-1');
  assert.equal(media[0].to, 'wx-original-owner');
  assert.equal(media[0].filePath, fs.realpathSync(abs));

  const failedPreview = await createWechatDeliveryPreview('manual-original', 'original', deps);
  const failed = await executeWechatDelivery(
    'manual-original',
    'original',
    { planId: failedPreview.plan!.planId, operationId: 'op-manual-original-fail', confirmed: true },
    { sendFile: async () => { throw new Error('模拟附件接口失败'); } }
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.state, 'unknown');
  assert.match(failed.message, /结果未知/);

  const unknown = readState();
  unknown.lastFromUserId = 'wx-other-user';
  unknown.downloadedFiles = unknown.downloadedFiles.map((item) => ({ ...item, fromUserId: undefined, sourceStatus: 'unverified' as const }));
  writeState(unknown);
  let called = false;
  const refused = await createWechatDeliveryPreview('manual-original', 'original', {
    sendFile: async () => {
      called = true;
      return { messageId: 'must-not-send', filekey: 'must-not-send' };
    }
  });
  assert.equal(refused.ok, false);
  assert.match(refused.message || '', /已停止回发/);
  assert.equal(called, false, '来源不明时不得调用 iLink');
});

test('法院短信下载的 PDF 自动发送到当前微信窗口，并留下独立附件审计', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const first = path.join(dir, 'court-auto-1.pdf');
  const second = path.join(dir, 'court-auto-2.pdf');
  fs.writeFileSync(first, PDF);
  fs.writeFileSync(second, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  const sentTexts: string[] = [];
  const media: SendFileParams[] = [];
  const creds = { ...testCredentials(), bindingEpoch: 1 };
  const outcome = await handleWechatIncomingMessage(
    textMessage('【法院】文书送达，请查收 https://zxfw.court.gov.cn/zxfw/#/x?qdbh=Q&sdbh=S&sdsin=K', 9501, 'wx-court-auto'),
    creds,
    {
      operationKey: 'court-auto-op-1',
      sendText: async (params) => { sentTexts.push(params.text); },
      handleCommand: async () => ({
        text: '已通过法院送达专用通道自动下载并保留 2 份 PDF：\n• court-auto-1.pdf\n• court-auto-2.pdf',
        downloadedFiles: [
          { fileName: 'court-auto-1.pdf', filePath: first, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' },
          { fileName: 'court-auto-2.pdf', filePath: second, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }
        ]
      }),
      sendFile: async (params) => {
        media.push(params);
        return { messageId: `media-court-${media.length}`, filekey: `file-key-${media.length}` };
      }
    }
  );
  assert.equal(outcome?.delivered, true);
  assert.equal(outcome?.fileDelivered, true);
  assert.equal(outcome?.fileDeliveryError, undefined);
  assert.equal(media.length, 2, '下载后的每份 PDF 必须真实发送为文件消息');
  assert.deepEqual(media.map((item) => item.to), ['wx-court-auto', 'wx-court-auto']);
  assert.deepEqual(media.map((item) => item.contextToken), ['ctx-9501', 'ctx-9501']);
  assert.deepEqual(media.map((item) => item.fileName), ['court-auto-1.pdf', 'court-auto-2.pdf']);
  assert.ok(media.every((item) => item.clientId?.startsWith('lh_court_file_')));
  assert.equal(new Set(media.map((item) => item.clientId)).size, 2, '不同文件使用不同幂等键');
  const expectedId = `lh_court_file_${createHash('sha256').update(`court-auto-op-1:${path.resolve(first)}`).digest('hex').slice(0, 24)}`;
  assert.equal(media[0].clientId, expectedId, '同一消息重放沿用同一客户端消息号');
  assert.match(outcome?.resultText || '', /PDF 原件发送到微信窗口】2\/2 份成功/);
  assert.match(outcome?.resultText || '', /court-auto-1\.pdf：已发送（消息 media-court-1）/);
  assert.match(outcome?.resultText || '', /court-auto-2\.pdf：已发送（消息 media-court-2）/);
  assert.match(outcome?.resultText || '', /自动下载并保留 2 份 PDF/);
  assert.equal(sentTexts.length, 2, '受理提示与最终回执仍分别发送');
  const audit = listWechatConversations(Number.MAX_SAFE_INTEGER, '[附件]').entries;
  assert.ok(audit.some((entry) => entry.sender === 'wx-court-auto' && entry.text === '[附件] court-auto-1.pdf' && entry.status === 'sent'));
  assert.ok(audit.some((entry) => entry.sender === 'wx-court-auto' && entry.text === '[附件] court-auto-2.pdf' && entry.status === 'sent'));
  const stored = readState().downloadedFiles.filter((item) => item.fileName.startsWith('court-auto-')).slice(-2);
  assert.equal(stored.length, 2);
  assert.ok(stored.every((item) => item.sourceStatus === 'verified' && item.sourceMessageId === '9501' && item.sourceContextToken === 'ctx-9501'));
});

test('法院 PDF 自动发送失败时如实告知，不冒充成功', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const first = path.join(dir, 'court-fail-1.pdf');
  const second = path.join(dir, 'court-fail-2.pdf');
  fs.writeFileSync(first, PDF);
  fs.writeFileSync(second, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  let attempts = 0;
  const outcome = await handleWechatIncomingMessage(
    textMessage('法院短信', 9502, 'wx-court-fail'),
    { ...testCredentials(), bindingEpoch: 1 },
    {
      sendText: async () => undefined,
      handleCommand: async () => ({
        text: '已自动下载并保留 2 份 PDF',
        downloadedFiles: [
          { fileName: 'court-fail-1.pdf', filePath: first, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' },
          { fileName: 'court-fail-2.pdf', filePath: second, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }
        ]
      }),
      sendFile: async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('模拟 iLink 附件拒绝');
        return { messageId: 'media-fail-1', filekey: 'file-key-fail-1' };
      }
    }
  );
  assert.equal(attempts, 2);
  assert.equal(outcome?.delivered, true);
  assert.equal(outcome?.fileDelivered, false);
  assert.match(outcome?.fileDeliveryError || '', /court-fail-2\.pdf：模拟 iLink 附件拒绝/);
  assert.match(outcome?.resultText || '', /1\/2 份成功/);
  assert.match(outcome?.resultText || '', /court-fail-2\.pdf：待核实（发送结果未知：模拟 iLink 附件拒绝）/);
  const audit = listWechatConversations(Number.MAX_SAFE_INTEGER, '[附件]').entries;
  assert.ok(audit.some((entry) => entry.sender === 'wx-court-fail' && entry.text === '[附件] court-fail-1.pdf' && entry.status === 'sent'));
  assert.ok(audit.some((entry) => entry.sender === 'wx-court-fail' && entry.text === '[附件] court-fail-2.pdf' && entry.status === 'failed' && entry.error?.includes('模拟 iLink 附件拒绝')));
});

test('疑似群聊会话不自动发送法院 PDF', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'court-group.pdf');
  fs.writeFileSync(abs, PDF);
  let mediaCalls = 0;
  const outcome = await handleWechatIncomingMessage(
    textMessage('法院短信', 9503, 'wx-group-user'),
    testCredentials(),
    {
      sendText: async () => undefined,
      handleCommand: async () => ({
        text: '已自动下载并保留 1 份 PDF',
        downloadedFiles: [{ fileName: 'court-group.pdf', filePath: abs, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }]
      }),
      sendFile: async () => {
        mediaCalls += 1;
        return { messageId: 'must-not-send', filekey: 'must-not-send' };
      }
    }
  );
  assert.equal(mediaCalls, 0, '无法确认是否个人会话时不得自动发附件');
  assert.equal(outcome?.fileDelivered, false);
  assert.match(outcome?.resultText || '', /0\/1 份成功/);
  assert.match(outcome?.resultText || '', /无法确认当前会话是个人聊天/);
});

test('法院短信 PDF 发送后的文字回执重放不重复发附件', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'court-replay.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  let commandCalls = 0;
  let mediaCalls = 0;
  let finalTextAttempts = 0;
  const message = textMessage('法院短信重放测试', 9504, 'wx-court-replay');
  const update = { msgs: [message], getUpdatesBuf: 'buf-court-replay' };
  const options = {
    handleCommand: async () => {
      commandCalls += 1;
      return {
        text: '已自动下载并保留 1 份 PDF',
        downloadedFiles: [{ fileName: 'court-replay.pdf', filePath: abs, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }]
      };
    },
    sendFile: async () => {
      mediaCalls += 1;
      return { messageId: 'media-court-replay-1', filekey: 'file-key-court-replay' };
    },
    sendText: async (params: { text: string }) => {
      if (!params.text.includes('PDF 原件发送到微信窗口')) return;
      finalTextAttempts += 1;
      if (finalTextAttempts === 1) throw new Error('模拟最终文字网络中断');
    }
  };
  await assert.rejects(processWechatUpdateBatch(update, { ...testCredentials(), bindingEpoch: 1 }, options), /最终文字网络中断/);
  assert.equal(commandCalls, 1);
  assert.equal(mediaCalls, 1);
  await processWechatUpdateBatch(update, { ...testCredentials(), bindingEpoch: 1 }, options);
  assert.equal(commandCalls, 1, '重放不重新下载或执行指令');
  assert.equal(mediaCalls, 1, '重放不重复发法院 PDF 附件');
  assert.equal(finalTextAttempts, 2, '只补发文字回执');
  const stored = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as {
    results: Record<string, { fromUserId: string; delivered: boolean; fileDelivered?: boolean }>;
  };
  const record = Object.values(stored.results).find((item) => item.fromUserId === 'wx-court-replay');
  assert.equal(record?.delivered, true);
  assert.equal(record?.fileDelivered, true);
});

test('下载期间微信换绑后不自动发送法院 PDF', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'court-rebound.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  let mediaCalls = 0;
  const outcome = await handleWechatIncomingMessage(
    textMessage('法院短信', 9505, 'wx-court-rebound'),
    { ...testCredentials(), bindingEpoch: 1 },
    {
      sendText: async () => undefined,
      handleCommand: async () => {
        const next = readState();
        next.credentials = { ...testCredentials(), botToken: 'rebound-token', bindingEpoch: 2 };
        next.lastBindingEpoch = 2;
        writeState(next);
        return {
          text: '已自动下载并保留 1 份 PDF',
          downloadedFiles: [{ fileName: 'court-rebound.pdf', filePath: abs, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }]
        };
      },
      sendFile: async () => {
        mediaCalls += 1;
        return { messageId: 'must-not-send', filekey: 'must-not-send' };
      }
    }
  );
  assert.equal(mediaCalls, 0, '绑定代次已变化时不得使用旧会话自动发附件');
  assert.equal(outcome?.fileDelivered, false);
  assert.match(outcome?.resultText || '', /0\/1 份成功/);
  assert.match(outcome?.resultText || '', /微信绑定已更换/);
});

test('N01 法院双件首件受理后解绑或换绑：首件一次、后件未发送并记录停止原因', async () => {
  for (const mode of ['unbind', 'rebind'] as const) {
    const dir = path.join(wechatInboxDir(), 'confirmed');
    fs.mkdirSync(dir, { recursive: true });
    const first = path.join(dir, `court-switch-${mode}-1.pdf`);
    const second = path.join(dir, `court-switch-${mode}-2.pdf`);
    fs.writeFileSync(first, PDF);
    fs.writeFileSync(second, PDF);
    const state = readState();
    state.credentials = { ...testCredentials(), bindingEpoch: 1 };
    state.lastBindingEpoch = 1;
    writeState(state);
    const from = `wx-court-switch-${mode}`;
    const media: SendFileParams[] = [];
    const outcome = await handleWechatIncomingMessage(
      textMessage('法院短信', mode === 'unbind' ? 9601 : 9602, from),
      { ...testCredentials(), bindingEpoch: 1 },
      {
        operationKey: `court-switch-${mode}-op`,
        sendText: async () => undefined,
        handleCommand: async () => ({
          text: '已自动下载并保留 2 份 PDF',
          downloadedFiles: [
            { fileName: `court-switch-${mode}-1.pdf`, filePath: first, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' },
            { fileName: `court-switch-${mode}-2.pdf`, filePath: second, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }
          ]
        }),
        sendFile: async (params) => {
          media.push(params);
          const next = readState();
          if (mode === 'unbind') {
            next.credentials = null;
          } else {
            next.credentials = { ...testCredentials(), botToken: 'rebound-token', bindingEpoch: 2 };
            next.lastBindingEpoch = 2;
          }
          writeState(next);
          return { messageId: 'media-switch-1', filekey: 'file-key-switch-1' };
        }
      }
    );
    assert.equal(media.length, 1, `${mode}: 解绑或换绑后不得发送第二份`);
    assert.equal(outcome?.fileDelivered, false);
    assert.match(outcome?.resultText || '', /1\/2 份成功/);
    assert.match(outcome?.resultText || '', new RegExp(`court-switch-${mode}-2\\.pdf：未发送（微信${mode === 'unbind' ? '已解绑' : '绑定已更换'}`));
    const stored = readState().downloadedFiles.filter((item) => item.fileName.startsWith(`court-switch-${mode}-`));
    assert.equal(stored.length, 2);
    const status = await import('../wechatChannel/service.js').then((m) => m.getWechatStatus());
    const secondView = status.downloadedFiles.find((item) => item.fileName === `court-switch-${mode}-2.pdf`);
    assert.equal(secondView?.courtDelivery?.state, 'blocked');
    assert.match(secondView?.courtDelivery?.reason || '', /未发送|未自动发送/);
  }
});

test('N01 首件受理后中断：重放三次首件不重复，后件不得越过未知项', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const first = path.join(dir, 'court-crash-1.pdf');
  const second = path.join(dir, 'court-crash-2.pdf');
  fs.writeFileSync(first, PDF);
  fs.writeFileSync(second, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  const from = 'wx-court-crash-replay';
  const messageId = '9610';
  const sha = createHash('sha256').update(PDF).digest('hex');
  const now = new Date().toISOString();
  const firstIntent = courtDeliveryIntentId({
    sourceMessageId: messageId, fromUserId: from, bindingEpoch: 1,
    fileName: 'court-crash-1.pdf', fileSha256: sha, index: 0
  });
  const secondIntent = courtDeliveryIntentId({
    sourceMessageId: messageId, fromUserId: from, bindingEpoch: 1,
    fileName: 'court-crash-2.pdf', fileSha256: sha, index: 1
  });
  saveWechatCourtDelivery({
    intentId: firstIntent, fileName: 'court-crash-1.pdf', fileSha256: sha, fromUserId: from,
    sourceMessageId: messageId, bindingEpoch: 1, operationKey: 'court-crash-op',
    state: 'accepted', messageId: 'prior-accepted-1', registeredAt: now, acceptedAt: now, updatedAt: now
  });
  saveWechatCourtDelivery({
    intentId: secondIntent, fileName: 'court-crash-2.pdf', fileSha256: sha, fromUserId: from,
    sourceMessageId: messageId, bindingEpoch: 1, operationKey: 'court-crash-op',
    state: 'registered', registeredAt: now, updatedAt: now
  });
  let mediaCalls = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const outcome = await handleWechatIncomingMessage(
      textMessage('法院短信', 9610, from),
      { ...testCredentials(), bindingEpoch: 1 },
      {
        operationKey: 'court-crash-op',
        sendText: async () => undefined,
        handleCommand: async () => ({
          text: '已自动下载并保留 2 份 PDF',
          downloadedFiles: [
            { fileName: 'court-crash-1.pdf', filePath: first, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' },
            { fileName: 'court-crash-2.pdf', filePath: second, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }
          ]
        }),
        sendFile: async () => {
          mediaCalls += 1;
          return { messageId: 'must-not-resend', filekey: 'must-not-resend' };
        }
      }
    );
    assert.equal(mediaCalls, 0, '重放不得再次发送首件或越过未知后件');
    assert.match(outcome?.resultText || '', /1\/2 份成功/);
    assert.match(outcome?.resultText || '', /court-crash-1\.pdf：通道已受理/);
    assert.match(outcome?.resultText || '', /court-crash-2\.pdf：待核实/);
  }
  assert.equal(getWechatCourtDelivery(firstIntent)?.state, 'accepted');
  assert.equal(getWechatCourtDelivery(secondIntent)?.state, 'registered');
});

test('R01 重开按对象找回未决和已受理回执，换绑/解绑不返回内容', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'reopen-lookup.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  state.downloadedFiles = [{
    id: 'reopen-file-1', fileName: 'reopen-lookup.pdf', filePath: abs, size: PDF.length,
    downloadedAt: new Date().toISOString(), sourceUrl: '', fromUserId: 'wx-reopen-owner',
    sourceStatus: 'verified', sourceMessageId: '9701', sourceContextToken: 'ctx-9701',
    sourceBindingEpoch: 1, sha256: createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
  }];
  writeState(state);
  const preview = await createWechatDeliveryPreview('reopen-file-1', 'original');
  assert.equal(preview.ok, true);
  const failed = await executeWechatDelivery('reopen-file-1', 'original', {
    planId: preview.plan!.planId, operationId: 'op-reopen-unknown', confirmed: true
  }, { sendFile: async () => { throw new Error('模拟通道超时'); } });
  assert.equal(failed.state, 'unknown');
  const foundUnknown = findWechatDeliveryForFile('reopen-file-1', 'original');
  assert.equal(foundUnknown.ok, true);
  assert.equal(foundUnknown.plan?.state, 'unknown');
  assert.equal(foundUnknown.plan?.operationId, 'op-reopen-unknown');
  assert.equal(foundUnknown.plan?.planId, preview.plan!.planId);
  const blockedPreview = await createWechatDeliveryPreview('reopen-file-1', 'original');
  assert.equal(blockedPreview.ok, false);
  assert.equal(blockedPreview.code, 'DELIVERY_RESULT_UNKNOWN');
  assert.equal(blockedPreview.existing?.operationId, 'op-reopen-unknown');

  // 换绑/解绑后对象查询和原操作号查询都不得返回任何回发内容
  const boundState = readState();
  boundState.credentials = null;
  writeState(boundState);
  const afterUnbind = findWechatDeliveryForFile('reopen-file-1', 'original');
  assert.equal(afterUnbind.ok, false);
  assert.equal(afterUnbind.plan, undefined);
  const byOpAfterUnbind = getAuthorizedWechatDeliveryByOperationId('op-reopen-unknown');
  assert.equal(byOpAfterUnbind.ok, false);

  // 全新已受理对象：重开能核实回执，并允许独立新预览（不擦除原证据）
  const absAccepted = path.join(dir, 'reopen-accepted.pdf');
  fs.writeFileSync(absAccepted, PDF);
  const stateAccepted = readState();
  stateAccepted.credentials = { ...testCredentials(), bindingEpoch: 1 };
  stateAccepted.lastBindingEpoch = 1;
  stateAccepted.downloadedFiles = [{
    id: 'reopen-file-2', fileName: 'reopen-accepted.pdf', filePath: absAccepted, size: PDF.length,
    downloadedAt: new Date().toISOString(), sourceUrl: '', fromUserId: 'wx-reopen-accepted',
    sourceStatus: 'verified', sourceMessageId: '9702', sourceContextToken: 'ctx-9702',
    sourceBindingEpoch: 1, sha256: createHash('sha256').update(fs.readFileSync(absAccepted)).digest('hex')
  }];
  writeState(stateAccepted);
  const preview2 = await createWechatDeliveryPreview('reopen-file-2', 'original');
  const accepted = await executeWechatDelivery('reopen-file-2', 'original', {
    planId: preview2.plan!.planId, operationId: 'op-reopen-accepted', confirmed: true
  }, { sendFile: async () => ({ messageId: 'accepted-msg-1', filekey: 'accepted-key-1' }) });
  assert.equal(accepted.state, 'accepted');
  const foundAccepted = findWechatDeliveryForFile('reopen-file-2', 'original');
  assert.equal(foundAccepted.ok, true);
  assert.equal(foundAccepted.plan?.state, 'accepted');
  assert.equal(foundAccepted.plan?.receipt?.messageId, 'accepted-msg-1');
  assert.equal(foundAccepted.plan?.operationId, 'op-reopen-accepted');
  const previewAgain = await createWechatDeliveryPreview('reopen-file-2', 'original');
  assert.equal(previewAgain.ok, true, '已受理后再次发送需要新预览确认');
  assert.notEqual(previewAgain.plan?.planId, preview2.plan?.planId);
  const stillOriginal = findWechatDeliveryForFile('reopen-file-2', 'original');
  assert.equal(stillOriginal.plan?.state, 'accepted', '新预览不得擦除原受理证据');
});

test('N01 下载完成前解绑：法院 PDF 零发送并记录未发送原因', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'court-unbind-download.pdf');
  fs.writeFileSync(abs, PDF);
  const state = readState();
  state.credentials = { ...testCredentials(), bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  writeState(state);
  let mediaCalls = 0;
  const outcome = await handleWechatIncomingMessage(
    textMessage('法院短信', 9603, 'wx-court-unbind-download'),
    { ...testCredentials(), bindingEpoch: 1 },
    {
      sendText: async () => undefined,
      handleCommand: async () => {
        const next = readState();
        next.credentials = null;
        writeState(next);
        return {
          text: '已自动下载并保留 1 份 PDF',
          downloadedFiles: [{ fileName: 'court-unbind-download.pdf', filePath: abs, size: PDF.length, url: 'https://zxfw.court.gov.cn/sms' }]
        };
      },
      sendFile: async () => {
        mediaCalls += 1;
        return { messageId: 'must-not-send', filekey: 'must-not-send' };
      }
    }
  );
  assert.equal(mediaCalls, 0);
  assert.equal(outcome?.fileDelivered, false);
  assert.match(outcome?.resultText || '', /0\/1 份成功/);
  assert.match(outcome?.resultText || '', /court-unbind-download\.pdf：未发送/);
});
