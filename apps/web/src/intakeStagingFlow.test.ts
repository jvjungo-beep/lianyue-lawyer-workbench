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
