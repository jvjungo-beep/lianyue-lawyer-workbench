/**
 * P0-01 / P0-02 整改回归：
 * - 后台识别阶段不自动外发、不创建待办；
 * - 缺少原消息/会话凭据视为未核实并拒发；
 * - 未知发送结果跨计划仍只能核对；
 * - 延迟确认保留文件使用原接收消息上下文，而非确认消息。
 */
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-p0-remediation-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { runDocumentIntake } = await import('../wechatChannel/documentIntake.js');
const { handleWechatIncomingMessage } = await import('../wechatChannel/service.js');
const { readState, writeState, wechatDataRoot, wechatInboxDir } = await import('../wechatChannel/store.js');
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
  const standaloneCalls: unknown[] = [];
  const stubs = {
    filePath: file,
    fileName: 'scan.pdf',
    from: 'wx-a',
    creds,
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
    createStandaloneTodoFn: ((input: unknown) => { standaloneCalls.push(input); return { id: 'todo-1' }; }) as never,
    caseDirectoriesFn: () => []
  };
  const result = await runDocumentIntake({ ...stubs, deferDelivery: true });
  assert.equal(result.ok, true);
  assert.equal(sent.length, 0, '识别阶段不得外发任何结果或错误');
  assert.equal(deadlines.length, 0, '识别阶段不得写入业务待办');
  assert.equal(standaloneCalls.length, 0, '未立项待办同样不得写入');
  // 安全默认：不显式关闭 deferDelivery 时也不得自动外发或写入任何待办。
  const defaultResult = await runDocumentIntake(stubs as never);
  assert.equal(defaultResult.ok, true);
  assert.equal(sent.length, 0, '默认不得外发');
  assert.equal(deadlines.length + standaloneCalls.length, 0, '默认不得创建案件或未立项待办');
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

function setupVerifiedFile(id: string, patch: Record<string, unknown> = {}) {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, `${id}.pdf`);
  const body = Buffer.from(`%PDF-1.7\n${id}\n%%EOF`);
  fs.writeFileSync(abs, body);
  const state = readState();
  state.credentials = creds;
  state.lastBindingEpoch = 1;
  state.downloadedFiles = [{
    id,
    fileName: `${id}.pdf`,
    filePath: abs,
    size: body.length,
    downloadedAt: new Date().toISOString(),
    sourceUrl: '',
    fromUserId: 'wx-a',
    sourceStatus: 'verified',
    sourceMessageId: `msg-${id}`,
    sourceContextToken: `ctx-${id}`,
    sourceBindingEpoch: 1,
    sha256: createHash('sha256').update(body).digest('hex'),
    ...patch
  }];
  writeState(state);
  return { abs, body };
}

test('P0-01/P0-02 缺少文件指纹一律拒发，绝不静默回填摘要', async () => {
  setupVerifiedFile('missing-sha', { sha256: undefined });
  const preview = await createWechatDeliveryPreview('missing-sha', 'original');
  assert.equal(preview.ok, false);
  assert.equal(preview.code, 'SOURCE_UNVERIFIED');
  assert.equal(readState().downloadedFiles.find((file) => file.id === 'missing-sha')?.sha256, undefined);
});

test('P0-02 回发台账结构损坏必须 fail-closed，不能当成空台账放行', async () => {
  setupVerifiedFile('bad-ledger');
  const ledger = path.join(wechatDataRoot(), 'wechat-deliveries.json');
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, JSON.stringify({ plans: [] }));
  try {
    const preview = await createWechatDeliveryPreview('bad-ledger', 'original');
    assert.equal(preview.ok, false);
    assert.equal(preview.code, 'DELIVERY_LEDGER_UNREADABLE');
    const execute = await executeWechatDelivery('bad-ledger', 'original', {
      planId: 'any', operationId: 'any', confirmed: true
    });
    assert.equal(execute.state, 'blocked');
    assert.equal(execute.code, 'DELIVERY_LEDGER_UNREADABLE');
  } finally {
    fs.rmSync(ledger, { force: true });
  }
});

test('P0-02 双预览后首计划结果未知时，第二计划与同操作号都不能再次外发', async () => {
  setupVerifiedFile('dual-preview');
  const first = await createWechatDeliveryPreview('dual-preview', 'original');
  const second = await createWechatDeliveryPreview('dual-preview', 'original');
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const unknown = await executeWechatDelivery('dual-preview', 'original', {
    planId: first.plan!.planId, operationId: 'op-dual-1', confirmed: true
  }, { sendFile: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(unknown.state, 'unknown');

  let sends = 0;
  const blockedOtherPlan = await executeWechatDelivery('dual-preview', 'original', {
    planId: second.plan!.planId, operationId: 'op-dual-2', confirmed: true
  }, { sendFile: async () => { sends += 1; return { messageId: 'should-not-send', filekey: 'x' }; } });
  assert.equal(blockedOtherPlan.state, 'unknown');
  assert.equal(blockedOtherPlan.code, 'DELIVERY_RESULT_UNKNOWN');
  const blockedSameOp = await executeWechatDelivery('dual-preview', 'original', {
    planId: second.plan!.planId, operationId: 'op-dual-1', confirmed: true
  }, { sendFile: async () => { sends += 1; return { messageId: 'should-not-send', filekey: 'x' }; } });
  assert.equal(blockedSameOp.state, 'blocked');
  assert.equal(blockedSameOp.code, 'OPERATION_CONFLICT');
  assert.equal(sends, 0, '未知结果后任何路径都不得产生第二次发送');
});

test('P0-02 回发执行把原会话凭据传给通道，不再丢失 sourceContextToken', async () => {
  setupVerifiedFile('with-token', {
    pendingDelivery: { state: 'awaiting_preview', text: '摘要正文', updatedAt: new Date().toISOString() }
  });
  const preview = await createWechatDeliveryPreview('with-token', 'summary');
  assert.equal(preview.ok, true);
  const sent: Array<{ contextToken?: string; to: string; clientId?: string }> = [];
  const result = await executeWechatDelivery('with-token', 'summary', {
    planId: preview.plan!.planId, operationId: 'op-with-token', confirmed: true
  }, {
    sendText: async (params) => { sent.push(params as never); }
  });
  assert.equal(result.state, 'accepted');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'wx-a');
  assert.equal(sent[0].contextToken, 'ctx-with-token');
  assert.equal(sent[0].clientId, 'lh_text_op-with-token');
});
