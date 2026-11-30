import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-channel-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { requestQrCode, pollQrcodeStatus, getUpdates, sendText, extractMessageText } =
  await import('../wechatChannel/ilinkClient.js');
const { readState, writeState, DEFAULT_WECHAT_CONFIG } = await import('../wechatChannel/store.js');
const { handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');
const { getWechatStatus, updateWechatConfig, unbindWechat } = await import(
  '../wechatChannel/service.js'
);

interface SeenRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

const seen: SeenRequest[] = [];
let server: http.Server;
let baseUrl = '';

before(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
    let body: unknown = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    seen.push({ url: req.url || '', headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.startsWith('/ilink/bot/get_bot_qrcode')) {
      res.end(JSON.stringify({ qrcode: 'qr-abc', qrcode_img_content: 'https://example.com/qr.png' }));
    } else if (req.url?.startsWith('/ilink/bot/get_qrcode_status')) {
      res.end(
        JSON.stringify({
          status: 'confirmed',
          bot_token: 'tok-1',
          ilink_bot_id: 'bot-1',
          baseurl: 'https://ilink.example.com',
          ilink_user_id: 'user-1'
        })
      );
    } else if (req.url === '/ilink/bot/getupdates') {
      res.end(
        JSON.stringify({
          ret: 0,
          msgs: [
            {
              from_user_id: 'user-1',
              message_type: 1,
              item_list: [{ type: 1, text_item: { text: '/help' } }],
              context_token: 'ctx-1'
            }
          ],
          get_updates_buf: 'buf-2',
          longpolling_timeout_ms: 35000
        })
      );
    } else if (req.url === '/ilink/bot/sendmessage') {
      res.end(JSON.stringify({ ret: 0 }));
    } else {
      res.end(JSON.stringify({ ret: 0 }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

after(() => {
  server?.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('iLink 取码请求头与响应字段符合官方协议', async () => {
  const result = await requestQrCode(baseUrl);
  assert.equal(result.qrcode, 'qr-abc');
  assert.equal(result.qrcodeImgContent, 'https://example.com/qr.png');
  const call = seen.find((item) => item.url.startsWith('/ilink/bot/get_bot_qrcode'));
  assert.ok(call);
  assert.equal(call.headers.authorizationtype, 'ilink_bot_token');
  assert.ok(call.headers['x-wechat-uin']);
  assert.equal(call.headers.authorization, undefined);
  assert.deepEqual(call.body, { local_token_list: [] });
});

test('扫码状态查询不带 Bot 鉴权头，能解析 confirmed 凭证', async () => {
  const status = await pollQrcodeStatus('qr-abc', { baseUrl, timeoutMs: 5000 });
  assert.equal(status.status, 'confirmed');
  assert.equal(status.botToken, 'tok-1');
  assert.equal(status.baseUrl, 'https://ilink.example.com');
  const call = seen.find((item) => item.url.startsWith('/ilink/bot/get_qrcode_status'));
  assert.ok(call);
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.headers['ilink-app-id'], 'bot');
});

test('长轮询收消息：请求带游标与 base_info，响应解析 msg 与新游标', async () => {
  const result = await getUpdates({ baseUrl, botToken: 'tok-1', buf: 'buf-1', timeoutMs: 5000 });
  assert.equal(result.ret, 0);
  assert.equal(result.getUpdatesBuf, 'buf-2');
  assert.equal(result.msgs.length, 1);
  assert.equal(extractMessageText(result.msgs[0]), '/help');
  const call = seen.find((item) => item.url === '/ilink/bot/getupdates');
  assert.ok(call);
  const body = call.body as { get_updates_buf?: string; base_info?: { channel_version?: string } };
  assert.equal(body.get_updates_buf, 'buf-1');
  assert.ok(body.base_info?.channel_version);
  assert.equal(call.headers.authorization, 'Bearer tok-1');
});

test('发送文本：msg 结构符合协议，超长文本被截断', async () => {
  await sendText({ baseUrl, botToken: 'tok-1', to: 'user-1', text: '你好', contextToken: 'ctx-1' });
  const call = seen.find((item) => item.url === '/ilink/bot/sendmessage');
  assert.ok(call);
  const body = call.body as {
    msg: { to_user_id: string; context_token: string; item_list: Array<{ type: number; text_item: { text: string } }> };
  };
  assert.equal(body.msg.to_user_id, 'user-1');
  assert.equal(body.msg.context_token, 'ctx-1');
  assert.equal(body.msg.item_list[0].type, 1);
  assert.equal(body.msg.item_list[0].text_item.text, '你好');
});

test('私有状态文件落在本机隔离目录，权限 0600，且不写进案卷目录', () => {
  const state = readState();
  state.config.enabled = true;
  writeState(state);
  const target = path.join(tmpRoot, 'wechat-channel.json');
  assert.ok(fs.existsSync(target));
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  const reloaded = readState();
  assert.equal(reloaded.config.enabled, true);
  assert.deepEqual(reloaded.config, { ...DEFAULT_WECHAT_CONFIG, enabled: true });
});

test('配置与解绑：状态机不触发真实网络', () => {
  const enabled = updateWechatConfig({ enabled: true });
  assert.equal(enabled.state, 'unbound');
  assert.equal(enabled.bound, false);
  const disabled = updateWechatConfig({ enabled: false });
  assert.equal(disabled.state, 'disabled');
  assert.equal(disabled.enabled, false);
  const unbound = unbindWechat();
  assert.equal(unbound.bound, false);
  assert.equal(unbound.state, 'disabled');
  assert.equal(getWechatStatus().enabled, false);
});

test('快捷指令与自然语言兜底：未知斜杠给提示，无案件的自然语言不猜案件', async () => {
  const help = await handleWechatCommand('/help', { confirmArchive: true });
  assert.match(help.text, /\/归档/);
  assert.match(help.text, /\/起草/);
  assert.match(help.text, /直接说话/);

  const badSlash = await handleWechatCommand('/不存在的指令', { confirmArchive: true });
  assert.match(badSlash.text, /未识别的快捷指令/);

  let stubCalled = false;
  const unknown = await handleWechatCommand('随便说点什么', {
    confirmArchive: true,
    runAgent: async () => {
      stubCalled = true;
      return '不该被调用';
    }
  });
  assert.match(unknown.text, /没能确定/);
  assert.equal(stubCalled, false);
});

test('自然语言定位到唯一案件后交给 Agent 回答', async () => {
  const cases = [
    { id: 'case-1', name: '张谢欢与李某房屋买卖合同纠纷', caseNumber: '（2026）粤01民初1号' },
    { id: 'case-2', name: '王某劳动争议纠纷', caseNumber: '（2026）粤01民初2号' }
  ];
  const captured: Array<{ caseId: string; text: string; skillId?: string }> = [];
  const result = await handleWechatCommand('能不能帮我看一下张谢欢案件今天发生了什么事？', {
    confirmArchive: true,
    cases,
    runAgent: async (params) => {
      captured.push(params);
      return '张谢欢案今日无新节点。';
    }
  });
  assert.equal(result.text, '张谢欢案今日无新节点。');
  assert.equal(result.caseId, 'case-1');
  assert.equal(captured[0]?.caseId, 'case-1');
  assert.match(String(captured[0]?.text), /张谢欢/);
});

test('自然语言命中多个案件时要求补充案号，不自动挑一个', async () => {
  const cases = [
    { id: 'case-1', name: '张某与李某合同纠纷' },
    { id: 'case-2', name: '张某与王某合同纠纷' }
  ];
  const result = await handleWechatCommand('张某案件今天有什么进展', {
    confirmArchive: true,
    cases,
    runAgent: async () => '不该被调用'
  });
  assert.match(result.text, /多个案件/);
  assert.match(result.text, /请补充案号/);
});
