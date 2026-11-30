import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-test-'));
process.env.CASE_STORAGE_ROOT = storage;

const { runtimeConfig } = await import('../config.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, saveDocumentPages, upsertDocument } = await import('../db.js');
const { buildDirectConversationHistory, buildLegalPatchYaml, getDirectLegalTools, runAgentTurn } = await import('../dshBridge.js');

const created = createNewCase({ caseName: '对话边界测试案件', caseNumber: '（2026）测002号' });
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

test('getDirectLegalTools exposes all 7 legal tools including get_case_profile', () => {
  const names = getDirectLegalTools().map((t) => t.function.name);
  assert.equal(names.length, 7);
  assert.ok(names.includes('get_case_profile'));
  assert.ok(names.includes('list_case_tree'));
  assert.ok(names.includes('search_case_evidence'));
  assert.ok(names.includes('read_document_pages'));
  assert.ok(names.includes('classify_and_move_file'));
  assert.ok(names.includes('update_case_profile'));
  assert.ok(names.includes('generate_evidence_list_docx'));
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

  const requests: Array<{ messages: ChatCompletionMessageParam[]; tools: ChatCompletionTool[] }> = [];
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
      allowCloudModels: true, agentEngine: 'dsh', chatProvider: 'deepseek',
      chatBaseUrl: `http://127.0.0.1:${address.port}/v1`, chatApiKey: 'synthetic-key'
    });
    const result = await runAgentTurn({
      caseId, skillId: 'hearing-preparation',
      userMessage: '明天开庭，按签收单核对交付争议和证据缺口', callbacks: {}
    });
    assert.equal(result.engineUsed, 'direct');
    assert.equal(result.finalText, draft);
    assert.equal(requests.length, 2);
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

test('buildLegalPatchYaml 为本地模型声明 litigation-local 路由与真实上下文窗口，DeepSeek 官方不声明', () => {
  const localYaml = buildLegalPatchYaml(caseId, {
    provider: 'litigation-local',
    model: 'qwen3.8-flash',
    maxTokens: 16384,
    localRoute: {
      baseURL: 'http://192.168.8.77:8000/v1',
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 262144,
      maxTokens: 16384
    }
  });
  assert.match(localYaml, /- id: llm-pi-ai/);
  assert.match(localYaml, /litigation-local:/);
  assert.match(localYaml, /baseURL: "http:\/\/192\.168\.8\.77:8000\/v1"/);
  assert.match(localYaml, /api: openai-completions/);
  assert.match(localYaml, /apiKeyEnv: "LITIGATION_LOCAL_MODEL_API_KEY"/);
  assert.match(localYaml, /contextWindow: 262144/);
  assert.match(localYaml, /maxTokens: 16384/);
  // MCP 注入与人设补丁不受本地路由影响
  assert.match(localYaml, /litigation-legal-mcp/);
  assert.match(localYaml, /system-prompt/);

  const deepseekYaml = buildLegalPatchYaml(caseId, {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    maxTokens: 8192
  });
  assert.doesNotMatch(deepseekYaml, /llm-pi-ai/);
  assert.match(deepseekYaml, /litigation-legal-mcp/);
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
