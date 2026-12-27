import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from './api';
import { DailyCaseLog } from './components/DailyCaseLog';

test('粘贴材料先调用暂存接口拿到回执，分析已存材料按 ID 调用', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    if (String(input).includes('/stage')) {
      return Response.json({
        intakeId: 'intake_12345678',
        operationId: 'stage-op-1',
        contentDigest: 'digest',
        state: 'pending_analysis',
        originalFileName: '粘贴材料.txt',
        createdAt: '2026-12-26T00:00:00.000Z'
      });
    }
    return Response.json({ items: [] });
  };
  try {
    const staged = await api.stageIntakeText({ text: '原文\n\n第二段', operationId: 'stage-op-1' });
    assert.equal(staged.intakeId, 'intake_12345678');
    await api.analyzeStagedIntake(['intake_12345678'], { mode: 'auto' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: '/api/intake/stage',
      method: 'POST',
      body: { text: '原文\n\n第二段', operationId: 'stage-op-1' }
    },
    {
      url: '/api/intake/analyze',
      method: 'POST',
      body: { intakeIds: ['intake_12345678'], mode: 'auto', forceMineru: false }
    }
  ]);
});

test('作为材料收件先保存后清空提交版本，等待期间的新输入不被清空', () => {
  const source = fs.readFileSync(new URL('./components/DailyCaseLog.tsx', import.meta.url), 'utf8');
  assert.match(source, /api\.stageIntakeText\(\{ text: raw, operationId \}\)/);
  assert.match(source, /setText\(\(current\) => \(current === raw \? '' : current\)\)/);
  assert.match(source, /正在保存/);
  assert.match(source, /已存本机，待分析/);
  assert.match(source, /收件保存失败/);
  assert.match(source, /原文仍保留在输入框/);
  // 先拿回执再清空：在 sendMaterial 函数体内 stageIntakeText 的调用位于清空输入之前。
  const sendMaterialSource = source.slice(source.indexOf('async function sendMaterial'));
  assert.ok(sendMaterialSource.indexOf('api.stageIntakeText') < sendMaterialSource.indexOf("setText((current) => (current === raw ? '' : current))"));
  assert.match(source, /api\.discardLogDraft/);
  assert.match(source, /INTAKE_ORIGINAL_CHANGED/);
  assert.match(source, /actionLockRef/);

  const html = renderToStaticMarkup(React.createElement(DailyCaseLog, {
    cases: [], onOpenCase: () => {}, onOpenStagedIntake: () => {}
  }));
  assert.match(html, /作为材料收件/);
});

test('收件箱显示原始名称、时间、来源与分析状态，支持预览后按 ID 分析，移除须确认', () => {
  const source = fs.readFileSync(new URL('./components/GlobalIntakeModal.tsx', import.meta.url), 'utf8');
  assert.match(source, /api\.analyzeStagedIntake\(\[intakeId\]/);
  assert.match(source, /已存本机，待分析/);
  assert.match(source, /原始名称/);
  assert.match(source, /来源：/);
  assert.match(source, /分析状态/);
  assert.match(source, /预览后开始分析/);
  assert.match(source, /查看原件/);
  assert.match(source, /确认移除/);
  assert.match(source, /解析失败（原件已保留）/);
});

test('N03 切换署名先冻结保存旧身份稿并等待新身份加载，不把旧正文写入乙草稿', () => {
  const source = fs.readFileSync(new URL('./components/DailyCaseLog.tsx', import.meta.url), 'utf8');
  assert.match(source, /切换前旧身份草稿保存失败/);
  assert.match(source, /旧稿已保留，可复制/);
  assert.match(source, /switchingIdentity/);
  assert.match(source, /setText\(''\)/);
  assert.match(source, /expectedVersion: previous\.draft\.version/);
  assert.match(source, /identityLoadSeq/);
  assert.match(source, /editorContextRef/);
  // 旧稿成功保存/失败保留之前不得用当前正文按新身份保存。
  const effectStart = source.indexOf('N03：切换署名/模式前');
  const effectEnd = source.indexOf('}, [author?.id, ownerKey, scope]);', effectStart);
  const effect = source.slice(effectStart, effectEnd);
  assert.ok(effect.indexOf('api.saveLogDraft(oldDraftId') < effect.indexOf('api.listLogDrafts'));
  assert.match(effect, /previous\.ownerKey/);
  assert.match(effect, /setSwitchingIdentity\(false\)/);
});

test('R05 无署名也先存本机草稿，收件失败保留可复制/核验/恢复卡片且操作号确定', () => {
  const source = fs.readFileSync(new URL('./components/DailyCaseLog.tsx', import.meta.url), 'utf8');
  assert.match(source, /collabDraftOwnerKey\(author\.id, collabStatus\) : 'local:default'/);
  assert.match(source, /stableTextDigest/);
  assert.match(source, /intake-stage:\$\{ownerKey\}/);
  assert.match(source, /核验暂存结果/);
  assert.match(source, /复制原文/);
  assert.match(source, /恢复到空白稿/);
  assert.match(source, /verifyStageIntent/);
  assert.match(source, /不会重复暂存/);
  // 无署名时自动存草稿不能因为 author 为空直接跳过。
  assert.doesNotMatch(source, /if \(!author \|\| !ownerKey \|\| !snapshot\.text\.trim\(\)/);
});

test('R11 收件指导按选中材料与允许字段逐字段应用，迟到响应不覆盖人工修改', () => {
  const source = fs.readFileSync(new URL('./components/GlobalIntakeModal.tsx', import.meta.url), 'utf8');
  assert.match(source, /仅指导选中材料（未选不发送）/);
  assert.match(source, /仅允许改文件名（锁定案件\/目录\/提醒\/原文）/);
  assert.match(source, /allowedFields: guidanceRenameOnly \? \['suggestedBaseName'\] : \[\.\.\.allFields\]/);
  assert.match(source, /lockedFields:/);
  assert.match(source, /items: selectedItems\.map/);
  assert.match(source, /editVersion: guidanceVersions\[it\.intakeId\]/);
  assert.match(source, /selectedGuidanceItems\.length === 0/);
  assert.match(source, /迟到的 AI 建议未覆盖你的选择/);
  assert.match(source, /res\.appliedChanges/);
  assert.match(source, /commitOperationsRef\.current\.delete\(key\)/);
  assert.match(source, /if \(seq !== guidanceSeq\.current\) return;/);
});
