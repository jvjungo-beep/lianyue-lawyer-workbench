import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-team-todo-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');
const { wechatTodoOperationId } = await import('../wechatChannel/teamTodoIntent.js');
const { readState, writeState } = await import('../wechatChannel/store.js');
const {
  getWechatStatus,
  handleWechatIncomingMessage,
  processWechatUpdateBatch
} = await import('../wechatChannel/service.js');

import type { IlinkMessage } from '../wechatChannel/ilinkClient.js';
import type {
  CreateTeamTodoInput,
  TeamPersonLike,
  TeamTodoGateway,
  TeamTodoRecordLike
} from '../wechatChannel/teamTodoIntent.js';

interface MockTodo extends TeamTodoRecordLike {
  id: string;
  operationId: string;
  content: string;
  assigneePersonKey?: string;
  caseId?: string;
}

function mockGateway() {
  const members: TeamPersonLike[] = [
    { personKey: 'person-self', name: '李四' },
    { personKey: 'person-zs', name: '张三' }
  ];
  const todos: MockTodo[] = [];
  const creates: CreateTeamTodoInput[] = [];
  const gateway: TeamTodoGateway = {
    resolveWechatUser: (fromUserId) =>
      fromUserId === 'wx-self' ? { personKey: 'person-self', name: '李四' } : null,
    getTeamTodoOverview: () => ({ members, activeItems: todos, historyItems: [] }),
    createTeamTodo: (input) => {
      creates.push(input);
      const todo: MockTodo = {
        id: `todo-${creates.length}`,
        operationId: input.operationId,
        content: input.content,
        assigneePersonKey: input.assigneePersonKey,
        caseId: input.caseId
      };
      todos.push(todo);
      return { todo };
    }
  };
  return { gateway, members, todos, creates };
}

function commandOptions(raw: string, gateway: TeamTodoGateway, messageId = 100) {
  return {
    confirmArchive: true,
    sender: { fromUserId: 'wx-self' },
    message: { text: raw, fromUserId: 'wx-self', messageId },
    teamTodoGateway: gateway,
    teamTodoClassifier: async () => {
      throw new Error('明确 slash 不应调用模型');
    },
    globalAnswer: {
      evidence: [],
      answerWithModel: async () => '普通问答结果'
    }
  };
}

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('slash 团队待办不经模型，默认记录人本人，落盘读回后才确认', async () => {
  const mock = mockGateway();
  const result = await handleWechatCommand(
    '/团队待办 核对证据目录',
    commandOptions('/团队待办 核对证据目录', mock.gateway, 101)
  );
  assert.match(result.text, /已记录团队待办/);
  assert.equal(result.todoId, 'todo-1');
  assert.equal(mock.creates.length, 1);
  assert.equal(mock.creates[0].recordedByPersonKey, 'person-self');
  assert.equal(mock.creates[0].assigneePersonKey, 'person-self');
  assert.equal(mock.creates[0].source, 'wechat');
  assert.equal(mock.creates[0].operationId, 'wechat:wx-self:101');
  assert.equal(mock.creates[0].caseId, undefined);
});

test('slash 派活精确唯一匹配成员，无案件也可创建', async () => {
  const mock = mockGateway();
  const raw = '/派活 张三 复核质证意见';
  const result = await handleWechatCommand(raw, {
    ...commandOptions(raw, mock.gateway, 102),
    cases: []
  });
  assert.match(result.text, /已派给张三/);
  assert.equal(mock.creates[0].assigneePersonKey, 'person-zs');
  assert.equal(mock.creates[0].caseId, undefined);
  assert.equal(mock.creates[0].caseNameSnapshot, undefined);
});

test('slash 待办正文含链接也不会被归档规则截获或发起网络请求', async () => {
  const mock = mockGateway();
  const raw = '/派活 张三 核对 https://example.invalid/evidence';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('测试禁止真实网络');
  };
  try {
    const result = await handleWechatCommand(raw, commandOptions(raw, mock.gateway, 106));
    assert.match(result.text, /已派给张三/);
    assert.equal(mock.creates[0].content, '核对 https://example.invalid/evidence');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('空待办和派活空正文只提示补内容，不解析绑定也不创建', async () => {
  const mock = mockGateway();
  let resolutions = 0;
  mock.gateway.resolveWechatUser = () => {
    resolutions += 1;
    return null;
  };
  for (const raw of ['/团队待办   ', '/派活 张三']) {
    const result = await handleWechatCommand(raw, commandOptions(raw, mock.gateway));
    assert.match(result.text, /补充/);
    assert.match(result.text, /未创建/);
  }
  assert.equal(resolutions, 0);
  assert.equal(mock.creates.length, 0);
});

test('自然语言待办使用结构化 JSON，保留明确日期且不走 answerGlobally', async () => {
  const mock = mockGateway();
  const raw = '帮我设置一个待办：2026-12-05 核对证据';
  let globalAnswers = 0;
  const result = await handleWechatCommand(raw, {
    ...commandOptions(raw, mock.gateway, 103),
    teamTodoClassifier: async (text) => {
      assert.equal(text, raw);
      return JSON.stringify({ kind: 'team_todo', content: '核对证据', dueAt: '2026-12-05' });
    },
    globalAnswer: {
      evidence: [],
      answerWithModel: async () => {
        globalAnswers += 1;
        return '不应回答';
      }
    }
  });
  assert.match(result.text, /已记录/);
  assert.equal(mock.creates[0].dueAt, '2026-12-05');
  assert.equal(globalAnswers, 0);
});

test('自然语言派活只在案件明确唯一时附带案件快照', async () => {
  const mock = mockGateway();
  const raw = '给张三派活：核对证据，案件：Alpha案';
  const result = await handleWechatCommand(raw, {
    ...commandOptions(raw, mock.gateway, 104),
    teamTodoClassifier: async () => ({
      kind: 'team_todo',
      content: '核对证据',
      assigneeName: '张三',
      caseName: 'Alpha案'
    }),
    cases: [
      { id: 'case-a', name: 'Alpha案', caseNumber: 'A-1' },
      { id: 'case-b', name: 'Beta案', caseNumber: 'B-1' }
    ]
  });
  assert.match(result.text, /已派给张三/);
  assert.equal(result.caseId, 'case-a');
  assert.equal(mock.creates[0].caseId, 'case-a');
  assert.equal(mock.creates[0].caseNameSnapshot, 'Alpha案');
});

test('案件无匹配或多匹配都不是创建门禁', async () => {
  for (const caseName of ['不存在案', '纠纷']) {
    const mock = mockGateway();
    const raw = `帮我设置一个待办：整理材料，案件：${caseName}`;
    const result = await handleWechatCommand(raw, {
      ...commandOptions(raw, mock.gateway),
      teamTodoClassifier: async () => ({ kind: 'team_todo', content: '整理材料', caseName }),
      cases: [
        { id: 'case-1', name: '甲纠纷案' },
        { id: 'case-2', name: '乙纠纷案' }
      ]
    });
    assert.match(result.text, /已记录/);
    assert.equal(mock.creates.length, 1);
    assert.equal(mock.creates[0].caseId, undefined);
    assert.equal(mock.creates[0].caseNameSnapshot, undefined);
  }
});

test('含待办/提醒的疑问句继续全局问答，普通问题甚至不调用分类器', async () => {
  const mock = mockGateway();
  let answers = 0;
  const query = await handleWechatCommand('团队待办有哪些？', {
    ...commandOptions('团队待办有哪些？', mock.gateway),
    teamTodoClassifier: async () => ({ kind: 'question', content: '团队待办有哪些？' }),
    globalAnswer: {
      evidence: [],
      answerWithModel: async () => {
        answers += 1;
        return '当前有 2 项';
      }
    }
  });
  assert.equal(query.text, '当前有 2 项');
  assert.equal(mock.creates.length, 0);

  const normal = await handleWechatCommand('合同效力如何分析？', {
    ...commandOptions('合同效力如何分析？', mock.gateway),
    teamTodoClassifier: async () => {
      throw new Error('普通问题不应调用待办分类器');
    },
    globalAnswer: {
      evidence: [],
      answerWithModel: async () => {
        answers += 1;
        return '普通回答';
      }
    }
  });
  assert.equal(normal.text, '普通回答');
  assert.equal(answers, 2);
  assert.equal(mock.creates.length, 0);
});

test('未知发送人只指导绑定，不读取成员或创建', async () => {
  const mock = mockGateway();
  let overviewReads = 0;
  mock.gateway.getTeamTodoOverview = () => {
    overviewReads += 1;
    return { members: mock.members, activeItems: mock.todos, historyItems: [] };
  };
  const raw = '/团队待办 核对材料';
  const result = await handleWechatCommand(raw, {
    ...commandOptions(raw, mock.gateway),
    sender: { fromUserId: 'wx-unknown' },
    message: { text: raw, fromUserId: 'wx-unknown', messageId: 105 }
  });
  assert.match(result.text, /绑定/);
  assert.match(result.text, /未创建/);
  assert.equal(overviewReads, 0);
  assert.equal(mock.creates.length, 0);
});

test('派活无匹配或同名多匹配都明确提示且不创建', async () => {
  const none = mockGateway();
  const missingRaw = '/派活 王五 核对材料';
  const missing = await handleWechatCommand(missingRaw, commandOptions(missingRaw, none.gateway));
  assert.match(missing.text, /没有精确匹配/);
  assert.equal(none.creates.length, 0);

  const multiple = mockGateway();
  multiple.members.push({ personKey: 'person-zs-2', name: '张三' });
  const duplicateRaw = '/派活 张三 核对材料';
  const duplicated = await handleWechatCommand(
    duplicateRaw,
    commandOptions(duplicateRaw, multiple.gateway)
  );
  assert.match(duplicated.text, /多名团队成员/);
  assert.equal(multiple.creates.length, 0);
});

test('坏 JSON、空正文、编造字段和模型不可用均不创建；明确 slash 始终可降级', async () => {
  for (const output of [
    '{bad json',
    { kind: 'team_todo', content: '' },
    { kind: 'team_todo', content: '编造原文没有的正文' },
    { kind: 'team_todo', content: '核对材料', assigneeName: '王五' },
    { kind: 'team_todo', content: '核对材料', caseName: 'Alpha案' },
    { kind: 'team_todo', content: '核对材料', dueAt: '2026-12-31' },
    { kind: 'team_todo', content: '核对材料', extra: '不允许' }
  ]) {
    const mock = mockGateway();
    const raw = '给张三派活：核对材料';
    const result = await handleWechatCommand(raw, {
      ...commandOptions(raw, mock.gateway),
      teamTodoClassifier: async () => output
    });
    assert.match(result.text, /未创建/);
    assert.equal(mock.creates.length, 0);
  }

  const unavailable = mockGateway();
  const naturalRaw = '帮我设置一个待办：核对材料';
  const natural = await handleWechatCommand(naturalRaw, {
    ...commandOptions(naturalRaw, unavailable.gateway),
    teamTodoClassifier: async () => {
      throw new Error('模型不可用');
    }
  });
  assert.match(natural.text, /未创建/);
  assert.equal(unavailable.creates.length, 0);

  const slashRaw = '/团队待办 核对材料';
  const slash = await handleWechatCommand(slashRaw, commandOptions(slashRaw, unavailable.gateway));
  assert.match(slash.text, /已记录/);
  assert.equal(unavailable.creates.length, 1);
});

test('重复消息返回原 todo，不再次调用创建', async () => {
  const mock = mockGateway();
  const raw = '/团队待办 重复消息只记一次';
  const options = commandOptions(raw, mock.gateway, 999);
  const first = await handleWechatCommand(raw, options);
  const second = await handleWechatCommand(raw, options);
  assert.equal(first.todoId, 'todo-1');
  assert.equal(second.todoId, 'todo-1');
  assert.match(second.text, /已记录/);
  assert.equal(mock.creates.length, 1);
});

test('写入抛错但回查找到原记录时确认成功，且不盲目重试写入', async () => {
  const mock = mockGateway();
  mock.gateway.createTeamTodo = (input) => {
    mock.creates.push(input);
    mock.todos.push({
      id: 'todo-persisted',
      operationId: input.operationId,
      content: input.content,
      assigneePersonKey: input.assigneePersonKey
    });
    throw new Error('连接中断');
  };
  const raw = '/团队待办 写入后断线';
  const result = await handleWechatCommand(raw, commandOptions(raw, mock.gateway, 1001));
  assert.match(result.text, /已记录/);
  assert.equal(result.todoId, 'todo-persisted');
  assert.equal(mock.creates.length, 1);
});

test('写失败且回查无记录、创建回执不可核对且回查失败都不谎称成功', async () => {
  const failed = mockGateway();
  failed.gateway.createTeamTodo = (input) => {
    failed.creates.push(input);
    throw new Error('磁盘写失败');
  };
  const raw1 = '/团队待办 写失败';
  const writeFailure = await handleWechatCommand(raw1, commandOptions(raw1, failed.gateway));
  assert.match(writeFailure.text, /结果未确认/);
  assert.doesNotMatch(writeFailure.text, /已记录/);
  assert.equal(failed.creates.length, 1);

  const unreadable = mockGateway();
  unreadable.gateway.createTeamTodo = (input) => {
    unreadable.creates.push(input);
    return { content: input.content };
  };
  let reads = 0;
  unreadable.gateway.getTeamTodoOverview = () => {
    reads += 1;
    if (reads > 1) throw new Error('回执读取失败');
    return { members: unreadable.members, activeItems: unreadable.todos, historyItems: [] };
  };
  const raw2 = '/团队待办 回执读失败';
  const readFailure = await handleWechatCommand(raw2, commandOptions(raw2, unreadable.gateway));
  assert.match(readFailure.text, /暂未读回/);
  assert.doesNotMatch(readFailure.text, /已记录/);
  assert.equal(unreadable.creates.length, 1);
});

test('operationId 优先消息 ID，缺 ID 时由发送人、原文、创建时间稳定哈希', () => {
  assert.equal(
    wechatTodoOperationId('原文', { fromUserId: 'wx' }, { text: '原文', seq: 88 }),
    'wechat:wx:seq:88'
  );
  const message = { text: '原文', createTimeMs: 123456 };
  const first = wechatTodoOperationId('原文', { fromUserId: 'wx' }, message);
  const replay = wechatTodoOperationId('原文', { fromUserId: 'wx' }, message);
  const otherTime = wechatTodoOperationId('原文', { fromUserId: 'wx' }, { ...message, createTimeMs: 123457 });
  assert.equal(first, replay);
  assert.match(first, /^wechat:wx:hash:[a-f0-9]{64}$/);
  assert.notEqual(first, otherTime);
});

const fakeCredentials = {
  botToken: 'test-only',
  ilinkBotId: 'bot-test',
  baseUrl: 'http://127.0.0.1:1',
  ilinkUserId: 'bot-user',
  boundAt: '2026-12-01T00:00:00.000Z'
};

function inbound(text: string, messageId: number, from = 'wx-service'): IlinkMessage {
  return {
    message_id: messageId,
    seq: messageId + 10000,
    client_id: `client-${messageId}`,
    from_user_id: from,
    message_type: 1,
    create_time_ms: 1700000000000 + messageId,
    context_token: `ctx-${messageId}`,
    item_list: [{ type: 1, text_item: { text } }]
  };
}

test('service 传递完整 sender/message 上下文，并记录发送人、todoId 和最近发送人', async () => {
  let seenOptions: Record<string, unknown> | undefined;
  const message = inbound('/团队待办 上下文', 2001);
  const outcome = await handleWechatIncomingMessage(message, fakeCredentials, {
    sendText: async () => undefined,
    handleCommand: async (_raw, options) => {
      seenOptions = options as unknown as Record<string, unknown>;
      return { text: '已记录团队待办', todoId: 'todo-audit' };
    }
  });
  assert.equal(outcome?.delivered, true);
  assert.deepEqual(seenOptions?.sender, { fromUserId: 'wx-service' });
  assert.deepEqual(seenOptions?.message, {
    text: '/团队待办 上下文',
    fromUserId: 'wx-service',
    messageId: 2001,
    seq: 12001,
    clientId: 'client-2001',
    createTimeMs: 1700000002001
  });
  const state = readState();
  const latest = state.recentResults.at(-1) as unknown as Record<string, unknown>;
  assert.equal(latest.fromUserId, 'wx-service');
  assert.equal(latest.todoId, 'todo-audit');
  const status = getWechatStatus();
  assert.equal(status.lastFromUserId, 'wx-service');
  assert.equal(status.recentResults[0]?.fromUserId, 'wx-service');
  assert.equal(status.recentResults[0]?.todoId, 'todo-audit');
});

test('syncBuf 整批完成后推进；回执失败重放只补发，不重复执行命令', async () => {
  const initial = readState();
  initial.syncBuf = 'cursor-old';
  writeState(initial);
  const batch = {
    msgs: [inbound('/help 一', 3001), inbound('/help 二', 3002)],
    getUpdatesBuf: 'cursor-new'
  };
  const executions: string[] = [];
  let failSecond = true;
  const sends: string[] = [];
  const options = {
    handleCommand: async (raw: string) => {
      executions.push(raw);
      return { text: `结果：${raw}` };
    },
    sendText: async (params: { text: string }) => {
      sends.push(params.text);
      if (failSecond && params.text === '结果：/help 二') throw new Error('模拟回执失败');
    }
  };

  await assert.rejects(processWechatUpdateBatch(batch, fakeCredentials, options), /模拟回执失败/);
  assert.deepEqual(executions, ['/help 一', '/help 二']);
  assert.equal(readState().syncBuf, 'cursor-old');

  failSecond = false;
  await processWechatUpdateBatch(batch, fakeCredentials, options);
  assert.deepEqual(executions, ['/help 一', '/help 二'], '重放不得重新执行任何已处理命令');
  assert.equal(sends.filter((text) => text === '结果：/help 二').length, 2, '仅补发失败回执');
  assert.equal(readState().syncBuf, 'cursor-new');

  const sendCount = sends.length;
  await processWechatUpdateBatch(batch, fakeCredentials, options);
  assert.equal(executions.length, 2);
  assert.equal(sends.length, sendCount, '已成功重放应直接跳过');
});

test('processedMessageKeys 持久化且有界，淘汰最旧消息', async () => {
  const messages = Array.from({ length: 501 }, (_, index) => inbound('/help', 10000 + index, 'wx-bound'));
  await processWechatUpdateBatch(
    { msgs: messages, getUpdatesBuf: 'cursor-bounded' },
    fakeCredentials,
    {
      handleCommand: async () => ({ text: 'ok' }),
      sendText: async () => undefined
    }
  );
  const saved = JSON.parse(
    fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')
  ) as { processedMessageKeys: string[]; results: Record<string, unknown> };
  assert.equal(saved.processedMessageKeys.length, 500);
  assert.equal(saved.processedMessageKeys.includes('wechat:wx-bound:10000'), false);
  assert.equal(saved.processedMessageKeys.includes('wechat:wx-bound:10500'), true);
  assert.equal(Object.keys(saved.results).length, 500);
});
