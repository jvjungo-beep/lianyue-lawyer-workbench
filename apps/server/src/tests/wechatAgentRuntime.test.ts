import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { removeTempDir, toPosixPath } from './helpers/winCompat.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-agent-runtime-test-'));
process.env.CASE_STORAGE_ROOT = path.join(tmpRoot, 'cases');
process.env.WECHAT_CHANNEL_DATA_ROOT = path.join(tmpRoot, 'wechat-private');
process.env.TEAM_TODO_DATA_ROOT = path.join(tmpRoot, 'team-private');
process.env.DEEPSEEK_API_KEY = 'runtime-test-key';
process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:65535';
process.env.DEEPSEEK_MODEL = 'deepseek-chat';
process.env.AGENT_ENGINE = 'dsh';
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { runWechatAgent, wechatSenderKey, buildWechatAgentPrompt } = await import('../wechatChannel/agentRuntime.js');
const {
  __setDshHarnessFactoryForTests,
  __getDshHarnessPoolSizeForTests,
  buildWechatPatchYaml,
  WECHAT_VERIFIED_SKILL_NAMES,
  closeAllDshHarnesses
} = await import('../dshBridge.js');
const { resolveDshRoutePlan } = await import('../modelProvider.js');

function context(rawText: string, fromUserId = 'wx-runtime') {
  return {
    rawText,
    fromUserId,
    operationId: `wechat:${fromUserId}:runtime-1`,
    confirmArchive: true
  };
}

after(async () => {
  __setDshHarnessFactoryForTests();
  await closeAllDshHarnesses();
  await removeTempDir(tmpRoot);
});

test('不同发送人的 dsh 会话、全电脑工作区与持久 sessionId 相互隔离', async () => {
  const sessionIds: string[] = [];
  __setDshHarnessFactoryForTests((options) => ({
    start: async () => undefined,
    close: async () => undefined,
    client: { request: async () => ({}) },
    run: async (_prompt: string, runOptions: { sessionId: string }) => {
      sessionIds.push(runOptions.sessionId);
      assert.equal(options.cwd, '/');
      return { finalResponse: 'dsh 已处理' };
    }
  }) as never);
  const left = await runWechatAgent({ context: context('查一下今天情况', 'wx-left') });
  const right = await runWechatAgent({ context: context('查一下今天情况', 'wx-right') });
  assert.equal(left.engineUsed, 'dsh');
  assert.equal(right.engineUsed, 'dsh');
  assert.deepEqual(sessionIds, [wechatSenderKey('wx-left'), wechatSenderKey('wx-right')]);
  assert.notEqual(sessionIds[0], sessionIds[1]);
  assert.equal(__getDshHarnessPoolSizeForTests(), 2);
});

test('dsh 会话已存在时通过 session/resume 接管而不是另起脚本', async () => {
  const resumes: string[] = [];
  __setDshHarnessFactoryForTests(() => ({
    start: async () => undefined,
    close: async () => undefined,
    client: { request: async (method: string) => { resumes.push(method); return {}; } },
    run: async (_prompt: string, runOptions: { sessionId: string }) => {
      if (!resumes.length) throw new Error('session already exists');
      return { finalResponse: `已恢复 ${runOptions.sessionId}` };
    }
  }) as never);
  const result = await runWechatAgent({ context: context('继续刚才的问题', 'wx-resume') });
  assert.equal(result.finalText, `已恢复 ${wechatSenderKey('wx-resume')}`);
  assert.deepEqual(resumes, ['session/resume']);
});

test('dsh 启动失败如实报错，不再回退 direct 脚本通道', async () => {
  __setDshHarnessFactoryForTests(() => { throw new Error('模拟 dsh 启动失败'); });
  await assert.rejects(runWechatAgent({ context: context('团队待办有哪些？') }), /模拟 dsh 启动失败/);
});

test('微信 patch 只注入已验证专用 skill 白名单，不暴露未验收技能、自研白名单或 channel MCP', () => {
  const patch = buildWechatPatchYaml('wechat-test', resolveDshRoutePlan());
  assert.match(patch, /danger-full-access/);
  assert.match(patch, /workspaceRoot: !!js process\.cwd\(\)/);
  assert.match(patch, /skill-filesystem/);
  assert.match(toPosixPath(patch), /\.agents\/skills/);
  assert.deepEqual([...WECHAT_VERIFIED_SKILL_NAMES], ['wechat-case-evidence', 'wechat-court-document', 'wechat-team-todo']);
  for (const name of WECHAT_VERIFIED_SKILL_NAMES) {
    assert.ok(toPosixPath(patch).includes(`skills/${name}`), `微信白名单应包含 ${name}`);
  }
  for (const name of ['legal-fact-chronology', 'contract-review', 'criminal-review', 'build-evidence-bundle', 'case-qa', 'doc-deep-read']) {
    assert.equal(patch.includes(`skills/${name}`), false, `未验收或非微信专用技能不应注入：${name}`);
  }
  assert.doesNotMatch(patch, /litigation-wechat-tool-guard/);
  assert.doesNotMatch(patch, /litigation-wechat-channel-mcp/);
  assert.doesNotMatch(patch, /LITIGATION_WECHAT_AGENT_TOKEN/);
});

test('微信 Qwen patch 同步当前思考档位和三档映射', () => {
  const patch = buildWechatPatchYaml('wechat-qwen-reasoning', {
    provider: 'litigation-local',
    model: 'qwen3.8-flash',
    maxTokens: 16384,
    localRoute: {
      baseURL: 'https://47.107.140.75:9443/v1',
      api: 'openai-responses',
      input: ['text', 'image'],
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 262144,
      maxTokens: 16384,
      reasoningEffort: 'low'
    }
  });
  assert.match(patch, /api: openai-responses/);
  assert.match(patch, /reasoning: low/);
  assert.match(patch, /reasoningEfforts:\n\s+low: low\n\s+medium: medium\n\s+high: high/);
  assert.doesNotMatch(patch, /off:/);
});

test('用户消息直接进入 dsh 全权限提示，不再生成自研工具清单', () => {
  const prompt = buildWechatAgentPrompt('帮我处理法院短信');
  assert.match(prompt, /dsh 原生工具、专用 skill、持久会话和全电脑工作区/);
  assert.match(prompt, /帮我处理法院短信/);
  assert.doesNotMatch(prompt, /WECHAT_AGENT_TOOL_DEFINITIONS/);
});
