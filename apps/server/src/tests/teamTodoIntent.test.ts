import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-team-todo-test-'));
process.env.WECHAT_CHANNEL_DATA_ROOT = tmpRoot;

const { handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');
const { handleTeamTodoCommand, parseTeamTodoIntent, wechatTodoOperationId } = await import('../wechatChannel/teamTodoIntent.js');
const { readState, writeState } = await import('../wechatChannel/store.js');
const {
  getWechatStatus,
  handleWechatIncomingMessage,
  processWechatUpdateBatch
} = await import('../wechatChannel/service.js');

import type { IlinkMessage } from '../wechatChannel/ilinkClient.js';
import type { WechatCommandOptions } from '../wechatChannel/commandAdapter.js';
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
  recordedByPersonKey?: string;
  assigneePersonKey?: string;
  dueAt?: string;
  caseId?: string;
  caseNameSnapshot?: string;
  source?: string;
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
        recordedByPersonKey: input.recordedByPersonKey,
        assigneePersonKey: input.assigneePersonKey,
        dueAt: input.dueAt,
        caseId: input.caseId,
        caseNameSnapshot: input.caseNameSnapshot,
        source: input.source
      };
      todos.push(todo);
      return { todo };
    }
  };
  return { gateway, members, todos, creates };
}

function mockDshAgentRunner(raw: string, gateway: TeamTodoGateway) {
  return async ({ testOptions }: { testOptions?: WechatCommandOptions }) => {
    const options = testOptions!;
    const teamResult = await handleTeamTodoCommand(raw, {
      sender: options.sender,
      message: options.message,
      gateway,
      classifyIntent: options.teamTodoClassifier,
      loadCases: () => options.cases || []
    });
    if (teamResult.handled) {
      return {
        finalText: teamResult.text || '',
        caseId: teamResult.caseId,
        todoId: teamResult.todoId,
        toolTrace: [],
        engineUsed: 'dsh' as const,
        modelLabel: 'mock-dsh'
      };
    }
    const answer = options.globalAnswer?.answerWithModel
      ? await options.globalAnswer.answerWithModel(raw, JSON.stringify(options.globalAnswer.evidence || options.globalAnswer.diskHits || []))
      : '普通问答结果';
    return { finalText: answer, toolTrace: [], engineUsed: 'dsh' as const, modelLabel: 'mock-dsh' };
  };
}

function commandOptions(raw: string, gateway: TeamTodoGateway, messageId = 100) {
  return {
    confirmArchive: true,
    agentRunner: mockDshAgentRunner(raw, gateway),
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

test('空待办和派活空正文只提示补内容，不创建，也不读取身份绑定', async () => {
  const mock = mockGateway();
  let resolutions = 0;
  mock.gateway.resolveWechatUser = () => {
    resolutions += 1;
    return { personKey: 'person-self', name: '李四' };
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

test('未绑定发送人的问答、查询、下载和任务均不再被 command 门禁拒绝', async () => {
  const mock = mockGateway();
  let resolutions = 0;
  mock.gateway.resolveWechatUser = () => { resolutions += 1; return null; };
  const cases = [{ id: 'case-a', name: '合同甲案' }, { id: 'case-b', name: '合同乙案' }];
  const optionsFor = (raw: string, messageId: number) => ({
    ...commandOptions(raw, mock.gateway, messageId),
    sender: { fromUserId: 'wx-unbound-all' },
    message: { text: raw, fromUserId: 'wx-unbound-all', messageId },
    cases
  });

  const plain = await handleWechatCommand('普通自然语言问题', {
    ...optionsFor('普通自然语言问题', 7000),
    globalAnswer: { evidence: [], answerWithModel: async () => '未绑定也能正常回答' }
  });
  assert.equal(plain.text, '未绑定也能正常回答');

  const teamQuestionRaw = '团队待办有哪些？';
  const teamQuestion = await handleWechatCommand(teamQuestionRaw, {
    ...optionsFor(teamQuestionRaw, 7001),
    teamTodoClassifier: async () => ({ kind: 'question', content: teamQuestionRaw }),
    globalAnswer: { evidence: [], answerWithModel: async () => '当前有 2 项团队待办' }
  });
  assert.equal(teamQuestion.text, '当前有 2 项团队待办');
  assert.equal(mock.creates.length, 0);

  let dashboardReads = 0;
  const today = await handleWechatCommand('/今日', {
    ...optionsFor('/今日', 7002),
    dashboard: () => {
      dashboardReads += 1;
      return {
        today: '2026-12-02', totalCases: 2, pendingDocuments: 0, overdueDeadlines: 0,
        conflictDays: 0, upcomingDeadlines: [], overdueItems: [], unscheduledItems: [], standaloneTodos: [], recentTasks: []
      };
    }
  });
  assert.match(today.text, /在办案件 2 件/);
  assert.equal(dashboardReads, 1);

  const caseResult = await handleWechatCommand('/案件 合同', optionsFor('/案件 合同', 7003));
  assert.match(caseResult.text, /合同甲案/);
  assert.match(caseResult.text, /合同乙案/);

  let deadlineReads = 0;
  const deadlines = await handleWechatCommand('/待办 合同甲案', {
    ...optionsFor('/待办 合同甲案', 7004),
    deadlineLister: () => { deadlineReads += 1; return []; }
  });
  assert.match(deadlines.text, /暂无未完成节点/);
  assert.equal(deadlineReads, 1);

  let taskReads = 0;
  const tasks = await handleWechatCommand('/任务', {
    ...optionsFor('/任务', 7005),
    taskLister: () => { taskReads += 1; return []; }
  });
  assert.match(tasks.text, /暂无后台任务/);
  assert.equal(taskReads, 1);

  let downloads = 0;
  const archive = await handleWechatCommand('/归档 https://example.invalid/a', {
    ...optionsFor('/归档 https://example.invalid/a', 7006),
    downloader: async () => {
      downloads += 1;
      return { fileName: 'unbound.pdf', filePath: path.join(tmpRoot, 'unbound.pdf'), size: 4 };
    }
  });
  assert.match(archive.text, /已下载 unbound.pdf/);
  assert.equal(archive.pendingArchive?.fileName, 'unbound.pdf');
  assert.equal(downloads, 1);

  let taskCreates = 0;
  let taskFinishes = 0;
  const draftRaw = '/起草 合同甲案 起草文书';
  const draft = await handleWechatCommand(draftRaw, {
    ...optionsFor(draftRaw, 7007),
    taskCreator: (input) => {
      taskCreates += 1;
      return {
        id: 'task-unbound', caseId: input.caseId, title: input.title, skillId: input.skillId,
        status: 'queued', inputSummary: input.inputSummary,
        createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z'
      };
    },
    taskFinisher: () => { taskFinishes += 1; }
  });
  assert.equal(draft.taskId, 'task-unbound');
  assert.equal(taskCreates, 1);
  assert.equal(taskFinishes, 1);
  assert.equal(resolutions, 0, '非团队待办指令不应读取微信身份绑定');
});

test('/待办 与 /起草 模糊多结果只回候选，不读首案也不创建首案任务', async () => {
  const mock = mockGateway();
  let deadlineReads = 0;
  let taskCreates = 0;
  let taskFinishes = 0;
  const common = {
    confirmArchive: true,
    sender: { fromUserId: 'wx-self' },
    teamTodoGateway: mock.gateway,
    cases: [{ id: 'case-a', name: '甲合同纠纷案' }, { id: 'case-b', name: '乙合同纠纷案' }],
    deadlineLister: () => { deadlineReads += 1; return []; },
    taskCreator: () => { taskCreates += 1; throw new Error('不应创建'); },
    taskFinisher: () => { taskFinishes += 1; }
  };
  const deadlines = await handleWechatCommand('/待办 合同', { ...common, message: { text: '/待办 合同', fromUserId: 'wx-self', messageId: 7101 } });
  assert.match(deadlines.text, /甲合同纠纷案/);
  assert.match(deadlines.text, /乙合同纠纷案/);
  assert.match(deadlines.text, /未读取/);
  assert.equal(deadlines.caseId, undefined);
  const draftRaw = '/起草 合同 起草起诉状';
  const draft = await handleWechatCommand(draftRaw, { ...common, message: { text: draftRaw, fromUserId: 'wx-self', messageId: 7102 } });
  assert.match(draft.text, /甲合同纠纷案/);
  assert.match(draft.text, /乙合同纠纷案/);
  assert.match(draft.text, /未创建任务/);
  assert.equal(draft.taskId, undefined);
  assert.equal(deadlineReads, 0);
  assert.equal(taskCreates, 0);
  assert.equal(taskFinishes, 0);
});

test('未绑定发送人可直接创建团队待办，绑定查询失败也自动回退', async () => {
  for (const resolveWechatUser of [() => null, () => { throw new Error('绑定配置不可用'); }]) {
    const mock = mockGateway();
    mock.gateway.resolveWechatUser = resolveWechatUser;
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
    assert.match(result.text, /已记录团队待办/);
    assert.doesNotMatch(result.text, /尚未绑定|操作已拒绝/);
    assert.equal(overviewReads, 1);
    assert.equal(mock.creates.length, 1);
    assert.equal(mock.creates[0].recordedByPersonKey, 'wechat_unbound');
    assert.equal(mock.creates[0].assigneePersonKey, 'wechat_unbound');
  }
});

test('未绑定发送人优先沿用工作台当前记录人，不强制另做微信绑定', async () => {
  const mock = mockGateway();
  mock.gateway.resolveWechatUser = () => null;
  mock.gateway.getTeamTodoOverview = () => ({
    members: mock.members,
    currentOperator: { personKey: 'person-self', name: '李四', available: true },
    activeItems: mock.todos,
    historyItems: []
  });
  const raw = '/团队待办 沿用当前记录人';
  const result = await handleWechatCommand(raw, {
    ...commandOptions(raw, mock.gateway),
    sender: { fromUserId: 'wx-unknown-current' },
    message: { text: raw, fromUserId: 'wx-unknown-current', messageId: 106 }
  });
  assert.match(result.text, /已记录团队待办/);
  assert.equal(mock.creates[0].recordedByPersonKey, 'person-self');
  assert.equal(mock.creates[0].assigneePersonKey, 'person-self');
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

test('预查重对同 operationId 的正文、记录人、负责人、日期和案件分歧全部报冲突', async () => {
  const divergences: Array<Partial<MockTodo>> = [
    { content: '另一正文' },
    { recordedByPersonKey: 'person-other' },
    { assigneePersonKey: 'person-other' },
    { dueAt: '2026-12-06' },
    { caseId: 'case-other' },
    { caseNameSnapshot: '另一案件' }
  ];
  for (const [index, divergence] of divergences.entries()) {
    const mock = mockGateway();
    const raw = '给张三派活：核对证据，2026-12-05，案件：Alpha案';
    const options = {
      ...commandOptions(raw, mock.gateway, 5000 + index),
      teamTodoClassifier: async () => ({ kind: 'team_todo', content: '核对证据', assigneeName: '张三', dueAt: '2026-12-05', caseName: 'Alpha案' }),
      cases: [{ id: 'case-a', name: 'Alpha案' }]
    };
    await handleWechatCommand(raw, options);
    Object.assign(mock.todos[0], divergence);
    const replay = await handleWechatCommand(raw, options);
    assert.match(replay.text, /冲突/);
    assert.doesNotMatch(replay.text, /已记录|已派给/);
    assert.equal(mock.creates.length, 1);
  }
});

test('创建异常后的回查同样完整比较所有字段，分歧不能伪装成功', async () => {
  for (const divergence of [
    { content: '另一正文' },
    { recordedByPersonKey: 'person-other' },
    { assigneePersonKey: 'person-other' },
    { dueAt: '2026-12-06' },
    { caseId: 'case-other' },
    { caseNameSnapshot: '另一案件' }
  ]) {
    const mock = mockGateway();
    mock.gateway.createTeamTodo = (input) => {
      mock.creates.push(input);
      mock.todos.push({
        id: 'todo-divergent', operationId: input.operationId, content: input.content,
        recordedByPersonKey: input.recordedByPersonKey, assigneePersonKey: input.assigneePersonKey,
        dueAt: input.dueAt, caseId: input.caseId, caseNameSnapshot: input.caseNameSnapshot, source: input.source,
        ...divergence
      });
      throw new Error('模拟写后断线');
    };
    const raw = '/团队待办 回查分歧';
    const result = await handleWechatCommand(raw, commandOptions(raw, mock.gateway, 6000));
    assert.match(result.text, /冲突/);
    assert.doesNotMatch(result.text, /已记录/);
    assert.equal(mock.creates.length, 1);
  }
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
      recordedByPersonKey: input.recordedByPersonKey,
      assigneePersonKey: input.assigneePersonKey,
      dueAt: input.dueAt,
      caseId: input.caseId,
      caseNameSnapshot: input.caseNameSnapshot,
      source: input.source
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

function unidentifiedInbound(text: string, from: string): IlinkMessage {
  return {
    from_user_id: from,
    message_type: 1,
    context_token: 'ctx-without-id',
    item_list: [{ type: 1, text_item: { text } }]
  };
}

test('service 传递完整 sender/message 上下文，并记录发送人、todoId 和最近发送人', async () => {
  let seenOptions: Record<string, unknown> | undefined;
  const message = inbound('/团队待办 上下文', 2001);
  const outcome = await handleWechatIncomingMessage(message, fakeCredentials, {
    sendText: async () => undefined,
    resolveWechatUser: () => ({ personKey: 'person-service', name: '测试成员' }),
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

test('service 入口不再核验发送人绑定，所有文本都进入 command', async () => {
  let commands = 0;
  let resolutions = 0;
  const sends: string[] = [];
  const dependencies = {
    sendText: async (params: { text: string }) => { sends.push(params.text); },
    resolveWechatUser: () => { resolutions += 1; throw new Error('入口不得读取绑定'); },
    handleCommand: async (raw: string) => { commands += 1; return { text: `已处理：${raw}` }; }
  };
  for (const [index, raw] of ['/今日', '自然语言', '/归档 https://example.invalid/a', '/起草 某案'].entries()) {
    const outcome = await handleWechatIncomingMessage(inbound(raw, 8100 + index, 'wx-service-unbound'), fakeCredentials, dependencies);
    assert.equal(outcome?.resultText, `已处理：${raw}`);
    assert.doesNotMatch(outcome?.resultText || '', /尚未绑定|操作已拒绝/);
  }
  assert.equal(commands, 4);
  assert.equal(resolutions, 0);
  assert.equal(sends.some((text) => text.includes('正在处理')), true, '未绑定自然语言也正常发送受理提示');
  const help = await handleWechatIncomingMessage(inbound('/help', 8110, 'wx-service-unbound'), fakeCredentials, dependencies);
  assert.equal(help?.resultText, '已处理：/help');
  assert.equal(commands, 5);
  assert.equal(resolutions, 0);
});

test('pendingArchive 按 fromUserId 隔离，确认一个发送人不清除另一个发送人的归档', async () => {
  const initial = readState();
  initial.pendingArchives = {};
  writeState(initial);
  const dependencies = {
    sendText: async () => undefined,
    resolveWechatUser: (fromUserId: string) => ({ personKey: `person-${fromUserId}`, name: '测试成员' }),
    handleCommand: async (raw: string) => raw.startsWith('/归档')
      ? { text: '待确认', pendingArchive: { fileName: `${raw.slice(-1)}.txt`, filePath: path.join(tmpRoot, `incoming-${raw.slice(-1)}.txt`), url: 'https://example.invalid/mock' } }
      : { text: '不应绕过确认' }
  };
  await handleWechatIncomingMessage(inbound('/归档 A', 8201, 'wx-archive-a'), fakeCredentials, dependencies);
  await handleWechatIncomingMessage(inbound('/归档 B', 8202, 'wx-archive-b'), fakeCredentials, dependencies);
  assert.ok(readState().pendingArchives['wx-archive-a']);
  assert.ok(readState().pendingArchives['wx-archive-b']);
  const confirmed = await handleWechatIncomingMessage(inbound('确认', 8203, 'wx-archive-a'), fakeCredentials, dependencies);
  assert.match(confirmed?.resultText || '', /已保留/);
  assert.equal(readState().pendingArchives['wx-archive-a'], undefined);
  assert.equal(readState().pendingArchives['wx-archive-b']?.fileName, 'B.txt');
  const cleaned = readState();
  cleaned.pendingArchives = {};
  writeState(cleaned);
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
    resolveWechatUser: () => ({ personKey: 'person-service', name: '测试成员' }),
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

test('无 messageId/seq/clientId/time 的同文消息用批次游标和索引区分，重放 key 稳定', async () => {
  fs.rmSync(path.join(tmpRoot, 'wechat-processed-messages.json'), { force: true });
  const initial = readState();
  initial.syncBuf = 'batch-cursor-old';
  writeState(initial);
  const batch = {
    msgs: [unidentifiedInbound('/help 同文', 'wx-no-id'), unidentifiedInbound('/help 同文', 'wx-no-id')],
    getUpdatesBuf: 'batch-cursor-new'
  };
  const executions: string[] = [];
  let failSecond = true;
  const options = {
    resolveWechatUser: () => ({ personKey: 'person-no-id', name: '测试成员' }),
    handleCommand: async (raw: string) => { executions.push(raw); return { text: `结果:${executions.length}` }; },
    sendText: async (params: { text: string }) => {
      if (failSecond && params.text === '结果:2') throw new Error('模拟第二条失败');
    }
  };
  await assert.rejects(processWechatUpdateBatch(batch, fakeCredentials, options), /模拟第二条失败/);
  assert.equal(executions.length, 2, '同文同发送人的两条消息不能合并成一个 key');
  const pending = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as { results: Record<string, { key: string }>; batchJournals: Record<string, string[]> };
  assert.equal(Object.keys(pending.results).length, 2);
  assert.ok(Object.keys(pending.results).every((key) => /:batch:[a-f0-9]{64}:[01]$/.test(key)));
  assert.equal(Object.keys(pending.batchJournals).length, 1);
  failSecond = false;
  await processWechatUpdateBatch(batch, fakeCredentials, options);
  assert.equal(executions.length, 2, '重放不能因 key 不稳定重新执行');
  assert.equal(readState().syncBuf, 'batch-cursor-new');
});

test('未提交 syncBuf 的批次 journal 不被后续 500 条缓存淘汰，重放只补发', async () => {
  fs.rmSync(path.join(tmpRoot, 'wechat-processed-messages.json'), { force: true });
  const initial = readState();
  initial.syncBuf = 'protected-old';
  writeState(initial);
  const protectedBatch = {
    msgs: [unidentifiedInbound('/help 保护一', 'wx-protected'), unidentifiedInbound('/help 保护二', 'wx-protected')],
    getUpdatesBuf: 'protected-new'
  };
  const executions: string[] = [];
  let failProtectedSecond = true;
  const protectedOptions = {
    resolveWechatUser: () => ({ personKey: 'person-protected', name: '测试成员' }),
    handleCommand: async (raw: string) => { executions.push(raw); return { text: raw === '/help 保护二' ? 'protected-second-result' : 'protected-first-result' }; },
    sendText: async (params: { text: string }) => {
      if (failProtectedSecond && params.text === 'protected-second-result') throw new Error('保护批次回执失败');
    }
  };
  await assert.rejects(processWechatUpdateBatch(protectedBatch, fakeCredentials, protectedOptions), /保护批次回执失败/);
  const pending = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as { results: Record<string, unknown> };
  const protectedKeys = Object.keys(pending.results);
  assert.equal(protectedKeys.length, 2);

  await processWechatUpdateBatch(
    { msgs: Array.from({ length: 501 }, (_, index) => inbound('/help', 30000 + index, 'wx-filler')), getUpdatesBuf: 'filler-new' },
    fakeCredentials,
    {
      resolveWechatUser: () => ({ personKey: 'person-filler', name: '测试成员' }),
      handleCommand: async () => ({ text: 'ok' }),
      sendText: async () => undefined
    }
  );
  const afterEviction = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as { results: Record<string, unknown>; batchJournals: Record<string, string[]> };
  for (const key of protectedKeys) assert.ok(afterEviction.results[key], 'journal 记录不得随普通缓存淘汰');
  assert.equal(Object.keys(afterEviction.batchJournals).length, 1);

  failProtectedSecond = false;
  await processWechatUpdateBatch(protectedBatch, fakeCredentials, protectedOptions);
  assert.equal(executions.length, 2, '已处理命令不得因缓存淘汰重新执行');
  const completed = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'wechat-processed-messages.json'), 'utf8')) as { batchJournals: Record<string, string[]>; processedMessageKeys: string[]; results: Record<string, unknown> };
  assert.equal(Object.keys(completed.batchJournals).length, 0);
  assert.equal(completed.processedMessageKeys.length, 500);
  assert.equal(Object.keys(completed.results).length, 500);
});

test('processedMessageKeys 持久化且有界，淘汰最旧消息', async () => {
  const messages = Array.from({ length: 501 }, (_, index) => inbound('/help', 10000 + index, 'wx-bound'));
  await processWechatUpdateBatch(
    { msgs: messages, getUpdatesBuf: 'cursor-bounded' },
    fakeCredentials,
    {
      resolveWechatUser: () => ({ personKey: 'person-bound', name: '测试成员' }),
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

test('微信只读查询可省略任务正文，创建候选仍必须提供原文正文', () => {
  assert.deepEqual(parseTeamTodoIntent('{"kind":"question"}', '查看团队待办'), { kind: 'question', content: '' });
  assert.throws(() => parseTeamTodoIntent('{"kind":"team_todo"}', '给仿真成员派活'), /content/);
});
