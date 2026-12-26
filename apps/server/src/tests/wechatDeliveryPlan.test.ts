/**
 * 改进项 01：微信摘要与原件只能回到可核实的原会话。
 * 覆盖验收 01-A（预览后各发一次、确认前零发送）、01-B（来源不明/换绑阻断、旧接口零发送）、
 * 01-C（异步识别先等预览、结果未知只核对不重发）。
 * 所有外发均使用本机记录型替身，不触碰真实联系人。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { SendFileParams } from '../wechatChannel/ilinkClient.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-delivery-plan-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { readState, writeState, wechatInboxDir } = await import('../wechatChannel/store.js');
const {
  createWechatDeliveryPreview,
  executeWechatDelivery,
  getWechatDeliveryByOperationId,
  reconcileWechatFiles
} = await import('../wechatChannel/fileDelivery.js');

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function stageFile(name: string, buffer = PDF): string {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, name);
  fs.writeFileSync(abs, buffer);
  return abs;
}

function resetState(overrides: Partial<ReturnType<typeof readState>> = {}) {
  const state = readState();
  state.credentials = {
    botToken: 'test-only',
    ilinkBotId: 'bot-test',
    baseUrl: 'http://127.0.0.1:1',
    ilinkUserId: 'bot-user',
    boundAt: '2026-12-26T00:00:00.000Z',
    bindingEpoch: 1
  };
  state.lastBindingEpoch = 1;
  state.lastFromUserId = null;
  state.downloadedFiles = [];
  writeState({ ...state, ...overrides });
}

/** 接收时登记的可核实文件：原消息、会话、绑定代次与指纹齐全。 */
function registerVerifiedFile(id: string, abs: string, from: string, epoch = 1) {
  const state = readState();
  state.downloadedFiles = [
    ...state.downloadedFiles.filter((item) => item.id !== id),
    {
      id,
      fileName: path.basename(abs),
      filePath: abs,
      size: PDF.length,
      downloadedAt: '2026-12-26T01:00:00.000Z',
      sourceUrl: '',
      fromUserId: from,
      sourceStatus: 'verified' as const,
      sourceMessageId: '9001',
      sourceContextToken: 'ctx-9001',
      sourceBindingEpoch: epoch,
      sha256: sha256(fs.readFileSync(abs))
    }
  ];
  writeState(state);
}

function doubles() {
  const texts: Array<{ to: string; text: string; clientId?: string }> = [];
  const files: SendFileParams[] = [];
  return {
    texts,
    files,
    deps: {
      sendText: async (params: { to: string; text: string; clientId?: string }) => {
        texts.push({ to: params.to, text: params.text, clientId: params.clientId });
      },
      sendFile: async (params: SendFileParams) => {
        files.push(params);
        return { messageId: `media-${files.length}`, filekey: `key-${files.length}` };
      },
      buildSummary: async () => '判决书摘要：被告应于十日内支付本金。'
    }
  };
}

test('01-A 预览显示甲会话与实际内容，确认前零发送，确认后各发一次且重放不重发', async () => {
  resetState();
  const abs = stageFile('case-a-judgment.pdf');
  registerVerifiedFile('file-a', abs, 'wx-jia');
  // 乙后来发消息：最近联系人变成乙，但来源仍是甲。
  const afterB = readState();
  afterB.lastFromUserId = 'wx-yi';
  writeState(afterB);

  const { texts, files, deps } = doubles();
  const summaryPlan = await createWechatDeliveryPreview('file-a', 'summary', deps);
  assert.equal(summaryPlan.ok, true);
  assert.equal(summaryPlan.plan?.to, 'wx-jia', '收件人来自已核实来源，不是最近联系人');
  assert.equal(summaryPlan.plan?.sourceConversation.fromUserId, 'wx-jia');
  assert.equal(summaryPlan.plan?.sourceConversation.messageId, '9001');
  assert.match(summaryPlan.plan?.content || '', /判决书摘要/);
  const originalPlan = await createWechatDeliveryPreview('file-a', 'original', deps);
  assert.equal(originalPlan.ok, true);
  assert.equal(originalPlan.plan?.sendMethod, 'file');
  assert.equal(texts.length + files.length, 0, '确认前零发送');

  const summaryResult = await executeWechatDelivery(
    'file-a',
    'summary',
    { planId: summaryPlan.plan!.planId, operationId: 'op-summary-a', confirmed: true },
    deps
  );
  assert.equal(summaryResult.ok, true);
  assert.equal(summaryResult.state, 'accepted');
  assert.match(summaryResult.message, /通道受理/);
  assert.match(summaryResult.message, /不代表对方已阅读/);
  const originalResult = await executeWechatDelivery(
    'file-a',
    'original',
    { planId: originalPlan.plan!.planId, operationId: 'op-original-a', confirmed: true },
    deps
  );
  assert.equal(originalResult.ok, true);
  assert.equal(texts.length, 1);
  assert.equal(files.length, 1);
  assert.equal(texts[0].to, 'wx-jia');
  assert.equal(files[0].to, 'wx-jia');
  assert.equal(texts[0].text, summaryPlan.plan?.content, '实际发送内容与预览一致');

  // 同号重放只核对，不重复发送。
  const replay = await executeWechatDelivery(
    'file-a',
    'summary',
    { planId: summaryPlan.plan!.planId, operationId: 'op-summary-a', confirmed: true },
    deps
  );
  assert.equal(replay.state, 'accepted');
  assert.equal(texts.length, 1, '重放不得再次发送');
  assert.equal(files.length, 1);
});

test('01-B 无来源旧件、带猜测来源的旧件与换绑后一律阻断，旧接口零发送', async () => {
  resetState();
  const { texts, files, deps } = doubles();

  // 补登记的无来源旧件。
  const legacyDir = path.join(wechatInboxDir(), 'incoming');
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyAbs = path.join(legacyDir, 'legacy-no-source');
  fs.writeFileSync(legacyAbs, PDF);
  const before = readState().downloadedFiles.length;
  reconcileWechatFiles();
  const legacy = readState().downloadedFiles.find((item) => item.filePath.endsWith('legacy-no-source.pdf'));
  assert.ok(legacy, '历史文件应补登记');
  assert.equal(legacy!.fromUserId, undefined, '补登记不得把最近来信人写成来源');
  assert.equal(legacy!.sourceStatus, 'legacy');
  assert.ok(readState().downloadedFiles.length > before);

  const legacyPreview = await createWechatDeliveryPreview(legacy!.id, 'original', deps);
  assert.equal(legacyPreview.ok, false);
  assert.match(legacyPreview.message || '', /已停止回发/);

  // 带猜测来源的旧记录：有 fromUserId 但没有来源证据。
  const guessedAbs = stageFile('guessed-source.pdf');
  const state = readState();
  state.lastFromUserId = 'wx-yi';
  state.downloadedFiles = [
    ...state.downloadedFiles,
    {
      id: 'guessed',
      fileName: 'guessed-source.pdf',
      filePath: guessedAbs,
      size: PDF.length,
      downloadedAt: '2026-12-20T00:00:00.000Z',
      sourceUrl: '',
      fromUserId: 'wx-jia'
    }
  ];
  writeState(state);
  const guessed = await createWechatDeliveryPreview('guessed', 'summary', deps);
  assert.equal(guessed.ok, false);
  assert.equal(guessed.code, 'SOURCE_UNVERIFIED');

  // 已核实文件在预览后换绑：代次不符即阻断。
  const boundAbs = stageFile('rebound.pdf');
  registerVerifiedFile('rebound', boundAbs, 'wx-jia', 1);
  const okPreview = await createWechatDeliveryPreview('rebound', 'original', deps);
  assert.equal(okPreview.ok, true);
  const rebound = readState();
  rebound.credentials = { ...rebound.credentials!, bindingEpoch: 2 };
  rebound.lastBindingEpoch = 2;
  writeState(rebound);
  const blocked = await executeWechatDelivery(
    'rebound',
    'original',
    { planId: okPreview.plan!.planId, operationId: 'op-rebound', confirmed: true },
    deps
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.code, 'BINDING_CHANGED');

  // 直接请求旧接口（无计划、无确认）零发送。
  const legacyCall = await executeWechatDelivery('rebound', 'original', {}, deps);
  assert.equal(legacyCall.ok, false);
  assert.equal(legacyCall.code, 'DELIVERY_PLAN_REQUIRED');
  const unconfirmed = await executeWechatDelivery(
    'rebound',
    'original',
    { planId: okPreview.plan!.planId, operationId: 'op-rebound', confirmed: false },
    deps
  );
  assert.equal(unconfirmed.code, 'CONFIRMATION_REQUIRED');
  assert.equal(texts.length + files.length, 0, '阻断路径不得调用通道');
});

test('01-C 异步识别结果先等预览，收件人不变；回包中断后重启再点只核对', async () => {
  resetState();
  const abs = stageFile('scanned.pdf');
  registerVerifiedFile('scanned', abs, 'wx-jia');
  const { texts, files, deps } = doubles();

  let resolveIntake: (value: { ok: boolean; text: string }) => void = () => {};
  const intakeDone = new Promise<{ ok: boolean; text: string }>((resolve) => {
    resolveIntake = resolve;
  });
  const recognizing = doubles();
  const first = await createWechatDeliveryPreview('scanned', 'summary', {
    ...deps,
    buildSummary: async () => '',
    runIntake: (() => intakeDone.then((result) => ({ ...result }))) as never
  });
  assert.equal(first.ok, false);
  assert.equal(first.code, 'NEEDS_RECOGNITION');
  assert.equal(texts.length, 0, '识别期间不得外发');
  assert.equal(recognizing.texts.length, 0);

  // 期间乙发来消息：最近联系人变化不影响来源。
  const afterB = readState();
  afterB.lastFromUserId = 'wx-yi';
  writeState(afterB);

  resolveIntake({ ok: true, text: '【scanned.pdf】判决书：十日内支付。' });
  await intakeDone;
  await new Promise((resolve) => setImmediate(resolve));

  const stored = readState().downloadedFiles.find((item) => item.id === 'scanned');
  assert.equal(stored?.pendingDelivery?.state, 'awaiting_preview');
  assert.equal(texts.length + files.length, 0, '识别完成也不得直接发给联系人');

  const preview = await createWechatDeliveryPreview('scanned', 'summary', deps);
  assert.equal(preview.ok, true);
  assert.equal(preview.plan?.to, 'wx-jia');
  assert.match(preview.plan?.content || '', /十日内支付/);

  // 通道已受理但回包中断：结果未知，禁止自动重发。
  let attempts = 0;
  const flaky = {
    ...deps,
    sendText: async () => {
      attempts += 1;
      throw new TypeError('fetch failed');
    }
  };
  const interrupted = await executeWechatDelivery(
    'scanned',
    'summary',
    { planId: preview.plan!.planId, operationId: 'op-scanned', confirmed: true },
    flaky
  );
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.state, 'unknown');
  assert.equal(attempts, 1);

  // 重启后按原操作号再点：只核对，替身发送总次数仍为一。
  const replay = await executeWechatDelivery(
    'scanned',
    'summary',
    { planId: preview.plan!.planId, operationId: 'op-scanned', confirmed: true },
    flaky
  );
  assert.equal(replay.state, 'unknown');
  assert.equal(attempts, 1, '结果未知时不得重发');
  const ledger = getWechatDeliveryByOperationId('op-scanned');
  assert.equal(ledger?.state, 'unknown');
  assert.equal(ledger?.to, 'wx-jia');
  assert.equal(files.length, 0);
});

test('通道明确拒绝时判为未发送，可重新预览后再确认', async () => {
  resetState();
  const abs = stageFile('rejected.pdf');
  registerVerifiedFile('rejected', abs, 'wx-jia');
  const { deps } = doubles();
  const preview = await createWechatDeliveryPreview('rejected', 'summary', deps);
  const rejected = await executeWechatDelivery(
    'rejected',
    'summary',
    { planId: preview.plan!.planId, operationId: 'op-rejected', confirmed: true },
    { ...deps, sendText: async () => { throw new Error('iLink 发送失败 ret=40001 频率限制'); } }
  );
  assert.equal(rejected.state, 'rejected');
  assert.match(rejected.message, /未发出/);
});
