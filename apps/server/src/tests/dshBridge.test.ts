import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-test-'));
process.env.CASE_STORAGE_ROOT = storage;

const { runtimeConfig } = await import('../config.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, saveCaseRow, saveDocumentPages, upsertDocument, getDocument } = await import('../db.js');
const { buildDirectConversationHistory, buildLegalPatchYaml, buildDshChildEnv, getDirectLegalTools, runAgentTurn } = await import('../dshBridge.js');

function seedCase(id: string, caseName: string): { rootPath: string; profile: CaseProfile } {
  const rootPath = path.join(storage, id);
  fs.mkdirSync(rootPath, { recursive: true });
  const profile: CaseProfile = {
    caseId: id, caseName, caseNumber: '（2026）测002号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.8, updatedAt: new Date().toISOString()
  };
  saveCaseRow(profile, rootPath, true);
  return { rootPath, profile };
}

const created = seedCase('case_dsh_bridge_fixture', '对话边界测试案件');
const caseId = created.profile.caseId;

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('buildDirectConversationHistory keeps multi-turn context, trims duplicate current turn, summarizes archive batches, and caps long history', () => {
  const longText = '长文本'.repeat(2000);
  const history = buildDirectConversationHistory(
    [
      {
        id: 'm1',
        caseId,
        role: 'user',
        content: '先看一下合同金额',
        createdAt: '2026-11-28T01:00:00Z'
      },
      {
        id: 'm2',
        caseId,
        role: 'assistant',
        content: longText,
        createdAt: '2026-11-28T01:00:05Z'
      },
      {
        id: 'm3',
        caseId,
        role: 'assistant',
        content: '已处理 2 份材料',
        metadata: {
          type: 'archive_batch',
          proposals: [
            {
              docId: 'd1',
              originalFileName: '合同.pdf',
              suggestedFileName: '20260101_合同.pdf',
              currentFolderPath: '02_我方提交材料/02_我方证据材料',
              targetFolderPath: '02_我方提交材料/02_我方证据材料',
              docType: '合同',
              partyRole: 'ours',
              docDate: '20260101',
              summary: '施工合同',
              confidence: 0.95,
              reason: '匹配',
              autoApplied: true,
              needsReview: false,
              status: 'confirmed'
            }
          ]
        },
        createdAt: '2026-11-28T01:01:00Z'
      },
      {
        id: 'm4',
        caseId,
        role: 'user',
        content: '违约金怎么算',
        createdAt: '2026-11-28T01:02:00Z'
      }
    ],
    '违约金怎么算'
  );

  assert.equal(history.length, 3);
  assert.equal(history[0].content, '先看一下合同金额');
  assert.ok(history[1].content.includes('（历史内容已截断）'));
  assert.ok(history[1].content.length < 4100);
  assert.ok(history[2].content.includes('已处理 2 份材料'));
  assert.ok(history[2].content.includes('20260101_合同.pdf'));
});

test('getDirectLegalTools exposes 8 legal tools including selected retainer DOCX generation', () => {
  const names = getDirectLegalTools().map((t) => t.function.name);
  assert.equal(names.length, 8);
  assert.ok(names.includes('get_case_profile'));
  assert.ok(names.includes('list_case_tree'));
  assert.ok(names.includes('search_case_evidence'));
  assert.ok(names.includes('read_document_pages'));
  assert.ok(names.includes('classify_and_move_file'));
  assert.ok(names.includes('update_case_profile'));
  assert.ok(names.includes('generate_evidence_list_docx'));
  assert.ok(names.includes('generate_retainer_docx'));
});

test('hearing preparation loads its skill and reads actual evidence with a read-only tool set', async () => {
  const docId = 'doc_synthetic_receipt';
  const fileName = '签收单.txt';
  const evidence = '签收记录：已收货 20 件。签字待核对。';
  const now = new Date().toISOString();
  upsertDocument({
    id: docId, caseId, folderPath: '', fileName, originalFileName: fileName, relPath: fileName,
    ext: '.txt', mimeType: 'text/plain', sizeBytes: Buffer.byteLength(evidence), sha256: 'synthetic-receipt',
    pageCount: 1, parseStatus: 'ready', isArchived: false, needsReview: false, createdAt: now, updatedAt: now
  });
  saveDocumentPages(caseId, docId, [{ pageNumber: 1, text: evidence, locatorType: 'line_range', startLine: 1, endLine: 1 }]);

  const requests: Array<{ messages: ChatCompletionMessageParam[]; tools: ChatCompletionTool[]; reasoning_effort?: string; max_tokens?: number }> = [];
  const draft = `签收单载明 20 件 [[ref:${docId}#page=1|签收单·行1-1]]。签字和验收状态待核。`;
  const model = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const delta = requests.length === 1
      ? { tool_calls: [{ index: 0, id: 'call_receipt', type: 'function', function: {
          name: 'read_document_pages', arguments: JSON.stringify({ docId, startPage: 1, endPage: 1 })
        } }] }
      : { content: draft };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const address = model.address();
  assert.ok(address && typeof address === 'object');
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true, agentEngine: 'dsh', chatProvider: 'law-firm-intranet',
      chatBaseUrl: `http://127.0.0.1:${address.port}/v1`, lawFirmApiKey: 'synthetic-key',
      chatModel: 'Qwen4-35B-A3B-uncensored-NVFP4', qwenReasoningEffort: 'high'
    });
    const result = await runAgentTurn({
      caseId, skillId: 'hearing-preparation',
      userMessage: '明天开庭，按签收单核对交付争议和证据缺口', callbacks: {}
    });
    assert.equal(result.engineUsed, 'direct');
    assert.equal(result.finalText, draft);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].reasoning_effort, 'high');
    assert.equal(requests[0].max_tokens, 65536);
    assert.deepEqual(requests[0].tools.map((tool) => tool.function.name), [
      'get_case_profile', 'list_case_tree', 'search_case_evidence', 'read_document_pages'
    ]);
    assert.match(String(requests[0].messages[0].content), /庭前准备[\s\S]*争议与证据/);
    const readResult = requests[1].messages.find((message) => message.role === 'tool');
    assert.equal(JSON.parse(String(readResult?.content)).pages[0].text, evidence);
  } finally {
    Object.assign(runtimeConfig, snapshot);
    await new Promise<void>((resolve) => model.close(() => resolve()));
  }
});

test('buildLegalPatchYaml 为 Qwen4 声明 none/low/high/xhigh 映射、真实上下文窗口及 insert 路由，DeepSeek 官方不声明', () => {
  const localPlan = {
    provider: 'litigation-local',
    model: 'Qwen4-35B-A3B-uncensored-NVFP4',
    maxTokens: 65536,
    localRoute: {
      baseURL: 'http://192.168.8.77:8000/v1',
      api: 'openai-completions',
      input: ['text'],
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 262144,
      maxTokens: 65536,
      reasoningEffort: 'high',
      qwenReasoning: true
    }
  } as const;
  const localYaml = buildLegalPatchYaml(caseId, localPlan);
  assert.match(localYaml, /- id: llm-pi-ai/);
  assert.match(localYaml, /litigation-local:/);
  assert.match(localYaml, /baseURL: "http:\/\/192\.168\.8\.77:8000\/v1"/);
  assert.match(localYaml, /api: openai-completions/);
  assert.match(localYaml, /apiKeyEnv: "LITIGATION_LOCAL_MODEL_API_KEY"/);
  assert.match(localYaml, /contextWindow: 262144/);
  assert.match(localYaml, /maxTokens: 65536/);
  assert.match(localYaml, /reasoning: high/);
  assert.match(localYaml, /reasoningEfforts:\n\s+off: none\n\s+low: low\n\s+high: high\n\s+xhigh: xhigh/);
  assert.doesNotMatch(localYaml, /medium|no_think/);

  const minimalYaml = buildLegalPatchYaml(caseId, localPlan, true);
  assert.match(minimalYaml, /- insert:\n\s+- id: llm-pi-ai/);
  assert.match(minimalYaml, /name: "@deepseek-ai\/dsh-llm-pi-ai"/);
  assert.match(minimalYaml, /reasoning: high/);
  assert.match(minimalYaml, /reasoningEfforts:\n\s+off: none\n\s+low: low\n\s+high: high\n\s+xhigh: xhigh/);

  // 网关旧别名 hy4.1-flash 已指向 Qwen4 后端：关闭思考同样发 none，不再发 no_think。
  const legacyPlan = {
    provider: 'litigation-local',
    model: 'hy4.1-flash',
    maxTokens: 65536,
    localRoute: {
      baseURL: 'https://47.107.140.75:9443/v1',
      api: 'openai-completions',
      input: ['text'],
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 262144,
      maxTokens: 65536,
      reasoningEffort: 'off',
      qwenReasoning: true
    }
  } as const;
  const legacyYaml = buildLegalPatchYaml(caseId, legacyPlan);
  assert.match(legacyYaml, /id: "hy4\.1-flash"/);
  assert.match(legacyYaml, /reasoning: off/);
  assert.match(legacyYaml, /reasoningEfforts:\n\s+off: none\n\s+low: low\n\s+high: high\n\s+xhigh: xhigh/);
  assert.doesNotMatch(legacyYaml, /no_think|medium|thinkingFormat: chat-template/);

  // MCP 注入与人设补丁不受本地路由影响
  assert.match(localYaml, /litigation-legal-mcp/);
  assert.match(localYaml, /system-prompt/);

  const deepseekYaml = buildLegalPatchYaml(caseId, {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    maxTokens: 8192,
    deepseekReasoningEffort: 'off'
  });
  assert.doesNotMatch(deepseekYaml, /llm-pi-ai/);
  assert.doesNotMatch(deepseekYaml, /reasoningEfforts|reasoning: (?:low|high|xhigh)/);
  assert.match(deepseekYaml, /- id: llm-deepseek\n  config:\n    reasoningEffort: off/);
  assert.match(deepseekYaml, /litigation-legal-mcp/);

  const deepseekMaxYaml = buildLegalPatchYaml(caseId, {
    provider: 'deepseek-official',
    model: 'deepseek-v4-pro',
    maxTokens: 8192,
    deepseekReasoningEffort: 'max'
  });
  assert.match(deepseekMaxYaml, /- id: llm-deepseek\n  config:\n    reasoningEffort: max/);

  const deepseekReadOnlyYaml = buildLegalPatchYaml(caseId, {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    maxTokens: 8192,
    deepseekReasoningEffort: 'high'
  }, true);
  assert.match(deepseekReadOnlyYaml, /- id: llm-deepseek\n  config:\n    reasoningEffort: high/);

  const deepseekProxyYaml = buildLegalPatchYaml(caseId, {
    provider: 'litigation-local',
    model: 'deepseek-v4-pro',
    maxTokens: 8192,
    localRoute: {
      baseURL: 'https://deepseek-proxy.example/v1',
      api: 'openai-completions',
      input: ['text'],
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 1000000,
      maxTokens: 8192,
      deepseekReasoning: 'high'
    }
  });
  assert.match(deepseekProxyYaml, /reasoning: high/);
  assert.match(deepseekProxyYaml, /thinkingFormat: deepseek/);
  assert.match(deepseekProxyYaml, /reasoningEfforts:\n\s+off:\n\s+low: low\n\s+high: high\n\s+max: max/);
});

test('runAgentTurn rejects immediately when cloud models are disabled even on dsh+deepseek', async () => {
  const snapshot = {
    allowCloudModels: runtimeConfig.allowCloudModels,
    agentEngine: runtimeConfig.agentEngine,
    chatProvider: runtimeConfig.chatProvider,
    chatBaseUrl: runtimeConfig.chatBaseUrl,
    chatApiKey: runtimeConfig.chatApiKey
  };
  try {
    runtimeConfig.allowCloudModels = false;
    runtimeConfig.agentEngine = 'dsh';
    runtimeConfig.chatProvider = 'deepseek';
    runtimeConfig.chatBaseUrl = 'https://api.deepseek.com';
    runtimeConfig.chatApiKey = 'dummy-key';

    await assert.rejects(
      () =>
        runAgentTurn({
          caseId,
          userMessage: '总结案件情况',
          callbacks: {}
        }),
      /隐私模式/
    );
  } finally {
    runtimeConfig.allowCloudModels = snapshot.allowCloudModels;
    runtimeConfig.agentEngine = snapshot.agentEngine;
    runtimeConfig.chatProvider = snapshot.chatProvider;
    runtimeConfig.chatBaseUrl = snapshot.chatBaseUrl;
    runtimeConfig.chatApiKey = snapshot.chatApiKey;
  }
});

type MockDelta = { content?: string; tool_calls?: Array<Record<string, unknown>> };

async function withMockDirectModel(
  respond: (round: number) => MockDelta,
  assertion: (context: { deltas: string[]; run: () => Promise<unknown> }) => Promise<void>
): Promise<void> {
  const state = { requests: 0 };
  const model = http.createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain mock request */ }
    state.requests += 1;
    const delta = respond(state.requests);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const address = model.address();
  assert.ok(address && typeof address === 'object');
  const snapshot = { ...runtimeConfig };
  const deltas: string[] = [];
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      agentEngine: 'direct',
      chatProvider: 'openai-compatible',
      chatBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      chatApiKey: '',
      lawFirmApiKey: 'must-not-be-used',
      chatModel: 'mock-direct'
    });
    const run = () => runAgentTurn({
      caseId,
      userMessage: '执行合成直连回归',
      timeoutMs: 0,
      idleTimeoutMs: 0,
      heartbeatIntervalMs: 0,
      callbacks: { onDelta: (text) => deltas.push(text) }
    });
    await assertion({ deltas, run });
  } finally {
    Object.assign(runtimeConfig, snapshot);
    await new Promise<void>((resolve) => model.close(() => resolve()));
  }
}

function mockListTreeCall(round: number): MockDelta {
  return {
    content: `中间说明${round}\n`,
    tool_calls: [{ index: 0, id: `call_${round}`, type: 'function', function: { name: 'list_case_tree', arguments: '{}' } }]
  };
}

test('direct 证据清单工具按正安全整数登记页数，小数等无效值统一占位一页', async () => {
  const { listDocuments, getDocumentPages } = await import('../db.js');
  const { default: mammoth } = await import('mammoth');
  const entries = [3.8, 3, 0, -1, Number.MAX_SAFE_INTEGER + 1, '3.8', '4'].map((pageCount, index) => ({
    name: '合成凭证' + index, pageCount, purpose: '证明收讫'
  }));
  await withMockDirectModel(
    round => round === 1 ? {
      tool_calls: [{ index: 0, id: 'evidence_pages', type: 'function', function: {
        name: 'generate_evidence_list_docx', arguments: JSON.stringify({ entries })
      } }]
    } : { content: '已生成合成清单' },
    async ({ run }) => {
      await run();
      const doc = listDocuments(caseId).find(item => item.docType === '证据清单');
      assert.ok(doc);
      const text = getDocumentPages(doc.id)[0].text;
      const { value } = await mammoth.extractRawText({ path: path.join(created.rootPath, doc.relPath) });
      const expected = [1, 3, 1, 1, 1, 1, 4];
      assert.deepEqual([...text.matchAll(/\| (\d+)页 \|/g)].map(match => Number(match[1])), expected);
      assert.deepEqual([...value.matchAll(/合成凭证\d+\s+我方｜原件\/复印件\s+(\d+)\s+证明收讫/g)]
        .map(match => Number(match[1])), expected);
    }
  );
});

test('direct 八轮工具耗尽必须失败，不返回可持久化的成功结果', async () => {
  let liveRequests = 0;
  await withMockDirectModel(
    (round) => { liveRequests = round; return mockListTreeCall(round); },
    async ({ run, deltas }) => {
      await assert.rejects(run, /连续 8 轮仅请求工具调用/);
      assert.equal(liveRequests, 8);
      assert.equal(deltas.join(''), Array.from({ length: 8 }, (_, i) => `中间说明${i + 1}\n`).join(''));
    }
  );
});

test('direct 第八轮正常答案成功，且中间展示文本与最终持久化文本一致', async () => {
  let liveRequests = 0;
  await withMockDirectModel(
    (round) => {
      liveRequests = round;
      return round === 8 ? { content: '第八轮最终答案' } : mockListTreeCall(round);
    },
    async ({ run, deltas }) => {
      const result = await run() as { finalText: string };
      assert.equal(liveRequests, 8);
      const expected = `${Array.from({ length: 7 }, (_, i) => `中间说明${i + 1}\n`).join('')}第八轮最终答案`;
      assert.equal(result.finalText, expected);
      assert.equal(deltas.join(''), result.finalText);
    }
  );
});

test('direct 空最终答案立即失败', async () => {
  await withMockDirectModel(
    () => ({ content: '  \n' }),
    async ({ run }) => assert.rejects(run, /空最终答案/)
  );
});

test('direct classify/move 拒绝操作其他案件的 docId', async () => {
  const other = seedCase('case_direct_other_fixture', '其他案件');
  const now = new Date().toISOString();
  upsertDocument({
    id: 'doc_other_case', caseId: other.profile.caseId, folderPath: '原目录', fileName: '其他案.txt',
    originalFileName: '其他案.txt', relPath: '原目录/其他案.txt', ext: '.txt', mimeType: 'text/plain',
    sizeBytes: 1, sha256: 'other-case-only', pageCount: 1, parseStatus: 'ready', isArchived: false,
    needsReview: false, createdAt: now, updatedAt: now
  });
  await withMockDirectModel(
    (round) => round === 1 ? {
      tool_calls: [{ index: 0, id: 'cross_case_move', type: 'function', function: {
        name: 'classify_and_move_file', arguments: JSON.stringify({ docId: 'doc_other_case', targetFolderPath: '05_办案工作底稿' })
      } }]
    } : { content: '已拒绝跨案操作' },
    async ({ run }) => {
      const result = await run() as { toolTrace: Array<{ summary?: string }> };
      assert.match(result.toolTrace[0]?.summary || '', /只能归档当前案件/);
      assert.equal(getDocument('doc_other_case')?.folderPath, '原目录');
    }
  );
});

test('M6-50 对话工具只接收手填清单，登记身份不得静默丢弃', async () => {
  const { listDocuments } = await import('../db.js');
  const count = () => listDocuments(caseId).filter(doc => doc.docType === '证据清单').length;
  const before = count();
  for (const identity of [{ docId: '已登记' }, { documentId: '登记件' }, { pageCountOverrideFor: '旧版' }]) {
    await withMockDirectModel(
      round => round === 1 ? {
        tool_calls: [{ index: 0, id: 'evidence_identity', type: 'function', function: {
          name: 'generate_evidence_list_docx',
          arguments: JSON.stringify({ entries: [{ ...identity, name: '登记材料', pageCount: 1, purpose: '合成测试' }] })
        } }]
      } : { content: '需在工作台重选材料' },
      async ({ run }) => { await run(); }
    );
    assert.equal(count(), before);
  }
});

test('P1-B dsh/MCP 子进程环境不得继承工作台启动票据、会话 Cookie/CSRF 或代理令牌', () => {
  const env = buildDshChildEnv({
    PATH: '/usr/bin',
    DEEPSEEK_BASE_URL: 'https://must-not-pass.example',
    WORKBENCH_BOOTSTRAP_TICKET: 'bootstrap-ticket-should-be-removed-0123456789',
    WORKBENCH_SESSION_COOKIE: 'cookie-should-be-removed',
    LITIGATION_WORKBENCH_CSRF: 'csrf-should-be-removed',
    LITIGATION_WORKBENCH_SESSION: 'session-should-be-removed',
    LITIGATION_API_BASE: 'http://127.0.0.1:3090',
    DEEPSEEK_API_KEY: 'parent-key',
    SAFE_FLAG: '1'
  }, '/tmp/dsh-home', 'effective-key', false);
  assert.equal(env.DEEPSEEK_BASE_URL, undefined);
  assert.equal(env.WORKBENCH_BOOTSTRAP_TICKET, undefined);
  assert.equal(env.WORKBENCH_SESSION_COOKIE, undefined);
  assert.equal(env.LITIGATION_WORKBENCH_CSRF, undefined);
  assert.equal(env.LITIGATION_WORKBENCH_SESSION, undefined);
  assert.equal(env.LITIGATION_API_BASE, 'http://127.0.0.1:3090');
  assert.equal(env.SAFE_FLAG, '1');
  assert.equal(env.DSH_HOME, '/tmp/dsh-home');
  assert.equal(env.DEEPSEEK_API_KEY, 'effective-key');
  assert.equal(env.DSH_TELEMETRY_DISABLED, '1');
});
