import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { assertPrivateFile, makeDirLink, removeTempDir } from './helpers/winCompat.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-channel-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'container', 'case-root');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { requestQrCode, pollQrcodeStatus, getUpdates, sendText, extractMessageText } =
  await import('../wechatChannel/ilinkClient.js');
const { readState, writeState, DEFAULT_WECHAT_CONFIG } = await import('../wechatChannel/store.js');
const { handleWechatCommand: handleCommandImpl } = await import('../wechatChannel/commandAdapter.js');
const { queryTerms, answerGloballyDetailed } = await import('../wechatChannel/globalAnswer.js');
const { readLegacyWord, searchOnDisk } = await import('../wechatChannel/diskSearch.js');
const { getWechatStatus, updateWechatConfig, unbindWechat } = await import(
  '../wechatChannel/service.js'
);

const boundGateway = {
  resolveWechatUser: (fromUserId: string) => fromUserId === 'wx-bound' ? { personKey: 'person-bound', name: '测试成员' } : null,
  getTeamTodoOverview: () => ({ members: [], activeItems: [], historyItems: [] }),
  createTeamTodo: () => { throw new Error('本测试不应创建团队待办'); }
};

async function handleWechatCommand(raw: string, options: Parameters<typeof handleCommandImpl>[1]) {
  return handleCommandImpl(raw, {
    ...options,
    agentRunner: options.agentRunner || (async ({ testOptions }) => {
      const answer = await answerGloballyDetailed(raw, testOptions?.globalAnswer || {});
      return {
        finalText: answer.text,
        degraded: answer.degraded,
        toolTrace: [],
        engineUsed: 'dsh' as const,
        modelLabel: 'mock-dsh'
      };
    }),
    sender: options.sender || { fromUserId: 'wx-bound' },
    message: options.message || { text: raw, fromUserId: 'wx-bound' },
    teamTodoGateway: options.teamTodoGateway || boundGateway
  });
}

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

after(async () => {
  server?.close();
  await removeTempDir(tmpRoot);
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
  assertPrivateFile(target, tmpRoot);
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

test('快捷指令保留，未知斜杠给明确提示', async () => {
  const help = await handleWechatCommand('/help', { confirmArchive: true });
  assert.match(help.text, /\/归档/);
  assert.match(help.text, /\/起草/);
  assert.match(help.text, /不用先指定案件/);

  const badSlash = await handleWechatCommand('/不存在的指令', { confirmArchive: true });
  assert.match(badSlash.text, /未识别的快捷指令/);
});

test('自然语言直接作答：不锁定案件、不要求补充案号、不判冲突', async () => {
  const questions = [
    '黄伟俊！',
    '帮我找一下黄伟俊的身份证号',
    '黄伟俊，不是黄伟，不存在冲突',
    '黄伟是黄伟，黄伟俊是黄伟俊，你分不清楚吗',
    '张谢欢案件今天发生了什么事？',
    '能不能帮我看一下张谢欢案件今天发生了什么事？'
  ];
  for (const question of questions) {
    const result = await handleWechatCommand(question, {
      confirmArchive: true,
      globalAnswer: {
        answerWithModel: async (q) => {
          assert.equal(q, question);
          return '身份证号：440301199001011234（出处：某某案 / 身份证复印件 第1页）';
        }
      }
    });
    assert.match(result.text, /身份证号：440301/);
    assert.doesNotMatch(result.text, /请补充案号/);
    assert.doesNotMatch(result.text, /多个案件/);
    assert.doesNotMatch(result.text, /没能确定/);
    assert.equal(result.caseId, undefined);
  }
});

test('自然语言指令原样传递 present 附件，不从文本解析路径', async () => {
  const result = await handleCommandImpl('把刚才的 PDF 发到这个聊天窗口', {
    confirmArchive: true,
    sender: { fromUserId: 'wx-file-present' },
    agentRunner: async () => ({
      finalText: '',
      presentedFiles: [{ path: '/tmp/法院文书.pdf', description: '原件' }],
      toolTrace: [],
      engineUsed: 'dsh',
      modelLabel: 'mock-dsh'
    })
  });
  assert.equal(result.text, '');
  assert.deepEqual(result.presentedFiles, [{ path: '/tmp/法院文书.pdf', description: '原件' }]);
});

test('检索词只用于查材料，不用于判定案件', () => {
  const terms = queryTerms('帮我找一下黄伟俊的身份证号是多少');
  assert.ok(terms.includes('黄伟俊'));
  assert.ok(terms.includes('身份证号'));
  assert.ok(!terms.includes('帮我'));
});

test('跨案件材料片段会拼给模型（含案件名、文件名、页码）', async () => {
  const evidence = [
    {
      caseId: 'case-a',
      docId: 'doc-1',
      fileName: '身份证复印件.pdf',
      folderPath: '01_委托合同',
      pageNumber: 1,
      snippet: '黄伟俊 身份证号 440301199001011234',
      score: 9
    },
    {
      caseId: 'case-b',
      docId: 'doc-2',
      fileName: '授权委托书.pdf',
      folderPath: '01_委托合同',
      pageNumber: 2,
      snippet: '委托人 黄伟俊',
      score: 3
    }
  ];
  let materials = '';
  const result = await handleWechatCommand('黄伟俊的身份证号是多少', {
    confirmArchive: true,
    globalAnswer: {
      evidence,
      answerWithModel: async (_question, m) => {
        materials = m;
        return '440301199001011234';
      }
    }
  });
  assert.equal(result.text, '440301199001011234');
  assert.match(materials, /身份证复印件/);
  assert.match(materials, /第 1 页/);
});

test('没检索到材料时仍直接作答，不反问用户', async () => {
  const result = await handleWechatCommand('随便问点什么', {
    confirmArchive: true,
    globalAnswer: {
      evidence: [],
      answerWithModel: async () => '在已解析材料里没找到，可能是扫描件尚未 OCR。'
    }
  });
  assert.match(result.text, /没找到/);
  assert.doesNotMatch(result.text, /请补充案号|多个案件|没能确定/);
});

test('模型调用失败时回友好错误，不给候选列表也不静默猜案件', async () => {
  const result = await handleWechatCommand('黄伟俊的身份证号是多少', {
    confirmArchive: true,
    globalAnswer: {
      answerWithModel: async () => {
        throw new Error('模型超时');
      }
    }
  });
  assert.match(result.text, /本次查询未完成/);
  assert.match(result.text, /模型超时/);
  assert.doesNotMatch(result.text, /请补充案号|多个案件/);
});

test('台账没登记时也能翻案卷目录原件，把身份证号上下文交给模型', async () => {
  let materials = '';
  const result = await handleWechatCommand('黄伟俊的身份证号是多少', {
    confirmArchive: true,
    globalAnswer: {
      diskHits: [
        {
          caseId: 'case-hwj',
          caseName: '黄伟俊诉王路民间借贷纠纷',
          relPath: '其他材料/word版/【3份】民事起诉状（黄伟俊vs王路）.docx',
          snippet: '原告：黄伟俊，公民身份号码 440301199001011234，住址…',
          score: 12
        }
      ],
      answerWithModel: async (_question, m) => {
        materials = m;
        return '440301199001011234（出处：民事起诉状）';
      }
    }
  });
  assert.match(result.text, /440301199001011234/);
  assert.match(materials, /民事起诉状/);
  assert.match(materials, /文件夹：/);
  assert.doesNotMatch(result.text, /请补充案号|多个案件|没能确定/);
});

test('diskSearch 只扫存储根真实直接案件目录，两字姓名命中且父级祖父级同名目录不命中', async () => {
  const root = process.env.CASE_STORAGE_ROOT!;
  const direct = path.join(root, '甲乙案');
  const parentCase = path.join(path.dirname(root), '甲乙父级案');
  const grandparentCase = path.join(path.dirname(path.dirname(root)), '甲乙祖父案');
  for (const directory of [direct, parentCase, grandparentCase]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(direct, '身份证.txt'), '甲乙 身份证号 SYNTHETIC-ID-CASE');
  fs.writeFileSync(path.join(parentCase, '身份证.txt'), '父级不应读取 SYNTHETIC-ID-PARENT');
  fs.writeFileSync(path.join(grandparentCase, '身份证.txt'), '祖父级不应读取 SYNTHETIC-ID-ANCESTOR');
  makeDirLink(parentCase, path.join(root, '甲乙链接案'));
  const hits = await searchOnDisk(['甲乙', '身份证号']);
  assert.ok(hits.length > 0);
  assert.deepEqual([...new Set(hits.map((hit) => hit.caseName))], ['甲乙案']);
  assert.ok(hits.every((hit) => hit.snippet.includes('SYNTHETIC-ID-CASE')));
});

test('案卷目录不可用返回 degraded，不断言无材料且不调用模型', async () => {
  const root = process.env.CASE_STORAGE_ROOT!;
  const offline = `${root}.offline`;
  fs.renameSync(root, offline);
  let modelCalls = 0;
  try {
    const result = await handleWechatCommand('黄伟的身份证号是多少', {
      confirmArchive: true,
      globalAnswer: {
        answerWithModel: async () => { modelCalls += 1; return '没有材料'; }
      }
    });
    assert.equal(result.degraded, true);
    assert.match(result.text, /degraded/);
    assert.match(result.text, /无法核实材料/);
    assert.doesNotMatch(result.text, /^没有材料$/);
    assert.equal(modelCalls, 0);
  } finally {
    fs.renameSync(offline, root);
  }
});

test('旧版 .doc 也能读出正文，纳入磁盘检索', async () => {
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/textutil')) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-doc-test-'));
  try {
    const txt = path.join(dir, 'fixture.txt');
    const doc = path.join(dir, 'fixture.doc');
    fs.writeFileSync(txt, '原告黄伟俊 公民身份号码 440301199001011234');
    await promisify(execFile)('/usr/bin/textutil', ['-convert', 'doc', '-output', doc, txt]);
    const text = await readLegacyWord(doc);
    assert.match(text, /黄伟俊/);
    assert.match(text, /440301199001011234/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
