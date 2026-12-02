import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-agent-tools-test-'));
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(tmpRoot, 'wechat-private');
process.env.TEAM_TODO_DATA_ROOT = path.join(tmpRoot, 'team-private');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb } = await import('../db.js');
const { listTasks } = await import('../workflowService.js');
const {
  createWechatAgentToken,
  executeWechatAgentTool,
  executeWechatAgentToolWithToken,
  releaseWechatAgentToken
} = await import('../wechatChannel/agentTools.js');
const { readState } = await import('../wechatChannel/store.js');

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
const members = [{ personKey: 'person-self', name: '李四', available: true }];
const todos: Array<Record<string, unknown>> = [];
const creates: Array<Record<string, unknown>> = [];
const gateway = {
  resolveWechatUser: () => null,
  getTeamTodoOverview: () => ({ members, activeItems: todos, historyItems: [] }),
  createTeamTodo: (input: Record<string, unknown>) => {
    creates.push(input);
    const todo = {
      id: `todo-${creates.length}`,
      operationId: input.operationId,
      content: input.content,
      recordedByPersonKey: input.recordedByPersonKey,
      assigneePersonKey: input.assigneePersonKey,
      source: input.source
    };
    todos.push(todo);
    return { todo };
  }
};

function context(operationId = 'wechat:wx-test:1') {
  return {
    rawText: '帮我记一下核对证据，并下载法院文书',
    fromUserId: 'wx-test',
    operationId,
    confirmArchive: true,
    teamTodoGateway: gateway,
    courtDownloader: async () => ({
      files: [{ filename: '法庭调查通知.pdf', mimetype: 'application/pdf', buffer: PDF }],
      failures: []
    })
  };
}

beforeEach(() => {
  creates.length = 0;
  todos.length = 0;
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('结构化团队待办不再二次分类，未绑定回退与操作幂等同时生效', async () => {
  const first = await executeWechatAgentTool('create_team_todo', { content: '核对证据' }, context());
  assert.equal(first.ok, true);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].recordedByPersonKey, 'wechat_unbound');
  assert.equal(creates[0].assigneePersonKey, 'wechat_unbound');
  const replay = await executeWechatAgentTool('create_team_todo', { content: '核对证据' }, context());
  assert.deepEqual(replay, first);
  assert.equal(creates.length, 1, '同一消息重复调用工具不得重复创建');
});

test('法院工具只返回 fileId 与 PDF 元数据，不泄露路径，重放不重复下载', async () => {
  const first = await executeWechatAgentTool('download_court_delivery', {
    url: 'https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=Q1&sdbh=S1&sdsin=K1'
  }, context('wechat:wx-test:court-1'));
  assert.equal(first.ok, true);
  const payload = (first.result as { pendingArchiveBatch: Array<{ fileId: string; fileName: string }> }).pendingArchiveBatch;
  assert.equal(payload.length, 1);
  assert.equal(payload[0].fileName, '法庭调查通知.pdf');
  assert.ok(payload[0].fileId);
  assert.equal(JSON.stringify(first).includes(tmpRoot), false);
  assert.equal(JSON.stringify(first).includes('filePath'), false);
  const pending = Object.values(readState().pendingArchiveBatches)[0];
  assert.equal(pending.length, 1);
  assert.equal(fs.readFileSync(pending[0].filePath).subarray(0, 5).toString('latin1'), '%PDF-');
  const replay = await executeWechatAgentTool('download_court_delivery', {
    url: 'https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=Q1&sdbh=S1&sdsin=K1'
  }, context('wechat:wx-test:court-1'));
  assert.deepEqual(replay, first);
});

test('任务工具只创建待审批任务并幂等，伪造额外字段被拒绝', async () => {
  const { profile } = createNewCase({ caseName: '工具任务测试案' });
  const args = { caseId: profile.caseId, instruction: '起草一份证据目录' };
  const first = await executeWechatAgentTool('create_case_task', args, context('wechat:wx-test:task-1'));
  assert.equal(first.ok, true);
  assert.equal(first.status, 'waiting_approval');
  assert.equal(listTasks().filter((task) => task.caseId === profile.caseId).length, 1);
  await executeWechatAgentTool('create_case_task', args, context('wechat:wx-test:task-1'));
  assert.equal(listTasks().filter((task) => task.caseId === profile.caseId).length, 1);
  await assert.rejects(
    executeWechatAgentTool('create_case_task', { ...args, filePath: '/etc/passwd' }, context('wechat:wx-test:task-2')),
    /未允许字段/
  );
});

test('工具 token 绑定固定发送人上下文，释放后不可再调用', async () => {
  const token = createWechatAgentToken(context('wechat:wx-test:token-1'));
  const result = await executeWechatAgentToolWithToken(token, 'get_team_todo_overview', {});
  assert.equal(result.ok, true);
  releaseWechatAgentToken(token);
  await assert.rejects(executeWechatAgentToolWithToken(token, 'get_today_overview', {}), /不存在或已过期/);
});

test('检索降级如实返回，不能用空命中伪装目录正常', async () => {
  fs.renameSync(process.env.CASE_STORAGE_ROOT!, `${process.env.CASE_STORAGE_ROOT!}.offline`);
  try {
    const result = await executeWechatAgentTool('search_case_materials', { terms: ['不存在材料'] }, context('wechat:wx-test:search-1'));
    assert.equal(result.ok, false);
    assert.ok(result.degraded);
  } finally {
    fs.renameSync(`${process.env.CASE_STORAGE_ROOT!}.offline`, process.env.CASE_STORAGE_ROOT!);
  }
});
