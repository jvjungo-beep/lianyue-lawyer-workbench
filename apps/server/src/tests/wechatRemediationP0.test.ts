/**
 * P0-01 / P0-02 整改回归：
 * - 后台识别阶段不自动外发、不创建待办；
 * - 缺少原消息/会话凭据视为未核实并拒发；
 * - 未知发送结果跨计划仍只能核对；
 * - 延迟确认保留文件使用原接收消息上下文，而非确认消息。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-p0-remediation-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { runDocumentIntake } = await import('../wechatChannel/documentIntake.js');
const { handleWechatIncomingMessage } = await import('../wechatChannel/service.js');
const { readState, writeState, wechatInboxDir } = await import('../wechatChannel/store.js');
const { createWechatDeliveryPreview, executeWechatDelivery } = await import('../wechatChannel/fileDelivery.js');

const creds = {
  botToken: 'test-only', ilinkBotId: 'bot-test', baseUrl: 'http://127.0.0.1:1',
  ilinkUserId: 'bot-user', boundAt: '2026-12-26T00:00:00.000Z', bindingEpoch: 1
};

test('P0-01 后台识别 deferDelivery 时不外发、不创建待办', async () => {
  const file = path.join(tmpRoot, 'scan.pdf');
  fs.writeFileSync(file, '%PDF-1.7\n%%EOF');
  const sent: unknown[] = [];
  const deadlines: unknown[] = [];
  const result = await runDocumentIntake({
    filePath: file,
    fileName: 'scan.pdf',
    from: 'wx-a',
    creds,
    deferDelivery: true,
    send: (async (params: unknown) => { sent.push(params); }) as never,
    extractText: async () => ({ text: '民事判决书 如不服本判决可在送达之日起十五日内上诉。', usedOcr: false }),
    extractStructure: async () => ({
      docType: '民事判决书', caseNumber: '（2026）合成1001号', parties: [], court: '',
      summary: '判决摘要', hearing: { date: '', time: '', place: '', quote: '' },
      preservation: { explicitExpiryDate: '', quote: '', propertySummary: '', court: '' },
      relationAnalysis: ''
    }) as never,
    cases: [],
    createDeadlineFn: ((input: unknown) => { deadlines.push(input); return { id: 'dl-1' }; }) as never,
    createStandaloneTodoFn: (() => ({ id: 'todo-1' })) as never,
    caseDirectoriesFn: () => []
  });
  assert.equal(result.ok, true);
  assert.equal(sent.length, 0, '识别阶段不得外发任何结果或错误');
  assert.equal(deadlines.length, 0, '识别阶段不得写入业务待办');
});

test('P0-02 缺少原消息或会话凭据的文件不能生成回发计划', async () => {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'missing-context.pdf');
  fs.writeFileSync(abs, '%PDF-1.7\n%%EOF');
  const state = readState();
  state.credentials = creds;
  state.lastBindingEpoch = 1;
  state.downloadedFiles = [{
    id: 'missing-context',
    fileName: 'missing-context.pdf',
    filePath: abs,
    size: 12,
    downloadedAt: new Date().toISOString(),
    sourceUrl: '',
    fromUserId: 'wx-a',
    sourceStatus: 'verified',
    sourceMessageId: '9001',
    // 缺少 sourceContextToken
    sourceBindingEpoch: 1,
    sha256: 'x'.repeat(64)
  }];
  writeState(state);
  const preview = await createWechatDeliveryPreview('missing-context', 'original');
  assert.equal(preview.ok, false);
  assert.equal(preview.code, 'SOURCE_UNVERIFIED');
  assert.match(preview.message || '', /来源证据不完整/);
});

test('P0-02 未知发送结果后重新预览被阻断，只能按原操作号核对', async () => {
  const { createHash } = await import('node:crypto');
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, 'unknown-result.pdf');
  const body = Buffer.from('%PDF-1.7\nunknown\n%%EOF');
  fs.writeFileSync(abs, body);
  const state = readState();
  state.credentials = creds;
  state.lastBindingEpoch = 1;
  state.downloadedFiles = [{
    id: 'unknown-result',
    fileName: 'unknown-result.pdf',
    filePath: abs,
    size: body.length,
    downloadedAt: new Date().toISOString(),
    sourceUrl: '',
    fromUserId: 'wx-a',
    sourceStatus: 'verified',
    sourceMessageId: '9100',
    sourceContextToken: 'ctx-9100',
    sourceBindingEpoch: 1,
    sha256: createHash('sha256').update(body).digest('hex')
  }];
  writeState(state);
  const preview = await createWechatDeliveryPreview('unknown-result', 'original', {});
  assert.equal(preview.ok, true);
  const result = await executeWechatDelivery('unknown-result', 'original', {
    planId: preview.plan!.planId, operationId: 'op-unknown-p0', confirmed: true
  }, { sendFile: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(result.state, 'unknown');
  const again = await createWechatDeliveryPreview('unknown-result', 'original', {});
  assert.equal(again.ok, false);
  assert.equal(again.code, 'DELIVERY_RESULT_UNKNOWN');
});

test('P0-02 延迟确认保留文件沿用原接收消息上下文，不使用确认消息代次', async () => {
  const incoming = path.join(wechatInboxDir(), 'incoming');
  fs.mkdirSync(incoming, { recursive: true });
  const pendingPath = path.join(incoming, 'delayed.pdf');
  fs.writeFileSync(pendingPath, '%PDF-1.7\ndelayed\n%%EOF');
  const state = readState();
  state.credentials = { ...creds, bindingEpoch: 1 };
  state.lastBindingEpoch = 1;
  state.pendingArchives = {};
  state.downloadedFiles = [];
  writeState(state);

  // 第一条消息（原接收）：/归档 返回待确认文件
  await handleWechatIncomingMessage({
    message_id: 8801,
    from_user_id: 'wx-delayed',
    message_type: 1,
    context_token: 'ctx-original-8801',
    item_list: [{ type: 1, text_item: { text: '/归档 https://example.test/file.pdf' } }]
  }, state.credentials!, {
    sendText: async () => undefined,
    handleCommand: (async () => ({
      text: '已下载，回复确认保留',
      pendingArchive: { fileName: 'delayed.pdf', filePath: pendingPath, url: 'https://example.test/file.pdf', size: 20 }
    })) as never
  });
  const storedPending = readState().pendingArchives['wx-delayed'];
  assert.equal(storedPending?.sourceMessageId, '8801');
  assert.equal(storedPending?.sourceContextToken, 'ctx-original-8801');
  assert.equal(storedPending?.sourceBindingEpoch, 1);

  // 第二条消息（确认）：消息号与会话凭据不同且此时换绑加代次
  const swapped = readState();
  swapped.credentials = { ...swapped.credentials!, bindingEpoch: 2 };
  swapped.lastBindingEpoch = 2;
  writeState(swapped);
  await handleWechatIncomingMessage({
    message_id: 8802,
    from_user_id: 'wx-delayed',
    message_type: 1,
    context_token: 'ctx-confirm-8802',
    item_list: [{ type: 1, text_item: { text: '确认' } }]
  }, swapped.credentials!, { sendText: async () => undefined });

  const saved = readState().downloadedFiles.find((item) => item.fileName === 'delayed.pdf');
  assert.ok(saved);
  assert.equal(saved?.sourceMessageId, '8801', '使用原接收消息 ID');
  assert.equal(saved?.sourceContextToken, 'ctx-original-8801', '使用原会话凭据');
  assert.equal(saved?.sourceBindingEpoch, 1, '保留原绑定代次');
  assert.notEqual(saved?.sourceStatus, 'verified', '换绑后不得视为可核实来源');
});
