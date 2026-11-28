import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WORKSPACE_ROOT = path.resolve(process.cwd(), '../..');
const storage = path.join(WORKSPACE_ROOT, '.test-tmp', 'dsh-bridge');
process.env.CASE_STORAGE_ROOT = storage;

const { runtimeConfig } = await import('../config.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { buildDirectConversationHistory, getDirectLegalTools, runAgentTurn } = await import('../dshBridge.js');

const created = createNewCase({ caseName: '对话边界测试案件', caseNumber: '（2026）测002号' });
const caseId = created.profile.caseId;

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(path.join(WORKSPACE_ROOT, '.test-tmp'), { recursive: true, force: true });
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
