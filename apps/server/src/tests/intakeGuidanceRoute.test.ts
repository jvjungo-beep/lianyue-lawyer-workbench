/**
 * R2-01：POST /api/intake/guidance 路由必须完整透传 allowedFields / lockedFields / items（含 editVersion），
 * 不得让锁定字段与过期版本穿透。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAllValidFolderPaths } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-guidance-route-'));
process.env.CASE_STORAGE_ROOT = root;
const { runtimeConfig } = await import('../config.js');
Object.assign(runtimeConfig, {
  caseStorageRoot: root,
  chatProvider: 'openai-compatible',
  chatBaseUrl: 'http://127.0.0.1:9/v1',
  chatApiKey: 'mock-only',
  chatModel: 'mock-dsh'
});
const { __setDshHarnessFactoryForTests } = await import('../dshBridge.js');
let mockReply: { reply: string; updates: Array<Record<string, unknown>> } = { reply: '未调整', updates: [] };
__setDshHarnessFactoryForTests(() => ({
  start: async () => undefined,
  close: async () => undefined,
  run: async () => ({ finalResponse: JSON.stringify(mockReply) }),
  client: { request: async () => ({}) }
}) as never);
const { createApp } = await import('../index.js');
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { getStagedIntakeItem, stageIntakeText } = await import('../intakeEngine.js');

const app = await createApp();
after(async () => {
  __setDshHarnessFactoryForTests();
  await app.close();
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

const headers = {
  host: '127.0.0.1:3090',
  'x-litigation-workbench': '1',
  'x-litigation-direct-user': '1',
  'x-litigation-work-author': 'unattributed'
};

test('R2-01 路由透传字段范围与版本：锁定字段不可穿透、过期 editVersion 拒绝、批量与旧客户端行为正确', async () => {
  const first = stageIntakeText({ text: '第一份传票正文', operationId: 'guidance-route-a' });
  const second = stageIntakeText({ text: '第二份传票正文', operationId: 'guidance-route-b' });
  const created = createNewCase({ caseName: '指导路由合成案' });
  const caseId = created.profile.caseId;
  const validFolder = getAllValidFolderPaths('civil_first')[0].path;
  const beforeFirst = getStagedIntakeItem(first.intakeId);
  assert.ok(beforeFirst);

  mockReply = {
    reply: '已按范围调整',
    updates: [
      {
        intake_id: first.intakeId,
        suggested_base_name: 'R2-01仅改名',
        matched_case_id: caseId,
        target_folder_path: validFolder,
        match_reason: '越界修改'
      }
    ]
  };

  // 1. 单条「仅允许改文件名（锁定案件/目录/原因）」经真实路由调用：只能改文件名。
  const single = await app.inject({
    method: 'POST',
    url: '/api/intake/guidance',
    headers,
    payload: {
      message: '只改文件名',
      history: [],
      intakeIds: [first.intakeId],
      allowedFields: ['suggestedBaseName'],
      lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'],
      items: [{
        intakeId: first.intakeId,
        allowedFields: ['suggestedBaseName'],
        lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase']
      }]
    }
  });
  assert.equal(single.statusCode, 200, single.body);
  const singleBody = single.json();
  assert.equal(singleBody.applied.length, 1, single.body);
  assert.deepEqual(Object.keys(singleBody.appliedChanges?.[0]?.fields || {}), ['intakeId', 'suggestedBaseName']);
  assert.equal(singleBody.appliedChanges[0].fields.matchedCaseId, undefined);
  assert.equal(singleBody.appliedChanges[0].fields.targetFolderPath, undefined);
  assert.ok(singleBody.rejected.some((item: { reason: string }) => /锁定|允许/.test(item.reason)));
  const afterSingle = getStagedIntakeItem(first.intakeId)!;
  assert.equal(afterSingle.matchedCaseId, null, '锁定案件不得被模型改写');
  assert.equal(afterSingle.targetFolderPath, beforeFirst!.targetFolderPath, '锁定归档目录不得被模型改写');
  assert.match(afterSingle.suggestedFileName, /^R2-01仅改名/);
  const editVersion = singleBody.versions[first.intakeId] as string;
  assert.ok(editVersion);

  // 2. 过期 editVersion 经路由调用必须被拒绝且零修改。
  mockReply = {
    reply: '不应写入',
    updates: [{ intake_id: first.intakeId, suggested_base_name: '过期版本不应写入' }]
  };
  const stale = await app.inject({
    method: 'POST',
    url: '/api/intake/guidance',
    headers,
    payload: {
      message: '改名',
      history: [],
      intakeIds: [first.intakeId],
      allowedFields: ['suggestedBaseName'],
      items: [{ intakeId: first.intakeId, allowedFields: ['suggestedBaseName'], editVersion: 'stale-version-xyz' }]
    }
  });
  assert.equal(stale.statusCode, 200, stale.body);
  const staleBody = stale.json();
  assert.equal(staleBody.applied.length, 0);
  assert.ok(staleBody.rejected.some((item: { reason: string }) => /过期/.test(item.reason)));
  assert.doesNotMatch(getStagedIntakeItem(first.intakeId)!.suggestedFileName, /过期版本不应写入/);

  // 3. 批量 2 份携带字段范围 + 逐项 scope：不再误报旧客户端，只按范围改文件名。
  mockReply = {
    reply: '批量仅改名',
    updates: [
      { intake_id: first.intakeId, suggested_base_name: '批量改名甲', matched_case_id: caseId },
      { intake_id: second.intakeId, suggested_base_name: '批量改名乙', target_folder_path: validFolder }
    ]
  };
  const batch = await app.inject({
    method: 'POST',
    url: '/api/intake/guidance',
    headers,
    payload: {
      message: '两份一起改名',
      history: [],
      intakeIds: [first.intakeId, second.intakeId],
      allowedFields: ['suggestedBaseName'],
      lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'],
      items: [
        { intakeId: first.intakeId, allowedFields: ['suggestedBaseName'], lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'] },
        { intakeId: second.intakeId, allowedFields: ['suggestedBaseName'], lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase'] }
      ]
    }
  });
  assert.equal(batch.statusCode, 200, batch.body);
  const batchBody = batch.json();
  assert.doesNotMatch(batchBody.reply, /旧客户端/);
  assert.equal(batchBody.applied.length, 2, batch.body);
  const afterBatchFirst = getStagedIntakeItem(first.intakeId)!;
  const afterBatchSecond = getStagedIntakeItem(second.intakeId)!;
  assert.match(afterBatchFirst.suggestedFileName, /^批量改名甲/);
  assert.match(afterBatchSecond.suggestedFileName, /^批量改名乙/);
  assert.equal(afterBatchFirst.matchedCaseId, null);
  assert.equal(afterBatchSecond.targetFolderPath, beforeFirst!.targetFolderPath);

  // 4. 旧客户端（不传任何字段范围）多份指导仍被安全降级拒绝。
  const legacy = await app.inject({
    method: 'POST',
    url: '/api/intake/guidance',
    headers,
    payload: { message: '旧客户端批量改名', history: [], intakeIds: [first.intakeId, second.intakeId] }
  });
  assert.equal(legacy.statusCode, 200, legacy.body);
  assert.match(legacy.json().reply, /旧客户端未提供允许字段范围/);
  assert.equal(legacy.json().applied.length, 0);
});
