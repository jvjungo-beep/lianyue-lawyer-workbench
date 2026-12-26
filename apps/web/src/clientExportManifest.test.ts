import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';

test('客户版导出带已确认清单摘要，补生成时间轴单独调用时间轴接口', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    return Response.json({ wordDocument: { id: 'doc-1' }, timelineDocument: null, entryCount: 1, warning: 'Word 已生成；JPG 时间轴未生成' });
  };
  try {
    await api.exportCaseWorkLogs('case-1', {
      operationId: 'op-1', planId: 'plan-1', confirmedManifestDigest: 'digest-1',
      confirmedEntries: [{ logId: 'log-1', included: true, clientContent: '对客正文' }]
    });
    await api.retryClientExportTimeline('case-1', { operationId: 'op-1', planId: 'plan-1' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: '/api/cases/case-1/logs/export',
      method: 'POST',
      body: {
        operationId: 'op-1', planId: 'plan-1', confirmedManifestDigest: 'digest-1',
        confirmedEntries: [{ logId: 'log-1', included: true, clientContent: '对客正文' }]
      }
    },
    {
      url: '/api/cases/case-1/logs/export/timeline',
      method: 'POST',
      body: { operationId: 'op-1', planId: 'plan-1' }
    }
  ]);
});

test('预览实际清单逐项展示并把生成与发送分开，补图不影响原 Word', () => {
  const source = fs.readFileSync(new URL('./components/CaseLogExportControls.tsx', import.meta.url), 'utf8');
  for (const label of ['案件：', '来源：', '日期范围：', '逐条实际对客文本', '疑似重复', '排除项', '落点：', '格式：', '尚未发送给客户']) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /confirmedManifestDigest: plan\.manifestDigest/);
  assert.match(source, /api\.retryClientExportTimeline\(caseId/);
  assert.match(source, /Word 已生成，可单独补时间轴/);
  assert.match(source, /补生成时间轴/);
  assert.match(source, /不触发微信或邮件发送/);
  assert.match(source, /不含署名、历史、撤销项与内部批注/);

  const app = fs.readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
  assert.match(app, /自然语言导出只做预览/);
  assert.match(app, /禁止 AI 自行批准/);
  assert.match(app, /尚未生成或发送任何文件/);
  assert.match(app, /setClientExportPlanRequest\(\{ caseId, plan, nonce: Date\.now\(\) \}\)/);
  assert.match(app, /initialClientExportPlan=\{clientExportPlanRequest\?\.caseId === currentCaseId \? clientExportPlanRequest\.plan : null\}/);
  assert.match(source, /initialClientPlan/);
  assert.match(source, /applyClientPlan\(initialClientPlan\)/);
  assert.match(source, /onInitialClientPlanConsumed\?\.\(\)/);
  const mcp = fs.readFileSync(new URL('../../../packages/legal-mcp/src/index.ts', import.meta.url), 'utf8');
  assert.match(mcp, /needsUserConfirmation: true/);
  assert.match(mcp, /AI 不得代为确认/);
  assert.match(mcp, /preview_case_work_logs/);
});

test('P0-06/P1-07 备份预览不显示对客文本区块，改选对客清单后换新操作号', () => {
  const source = fs.readFileSync(new URL('./components/CaseLogExportControls.tsx', import.meta.url), 'utf8');
  assert.match(source, /plan\.purpose === 'client_report'/);
  assert.match(source, /clientOperation\.current = ''/);
  const mcp = fs.readFileSync(new URL('../../../packages/legal-mcp/src/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(mcp, /\/api\/team-collab\/status'\)\.catch\(\(\) => null\)/);
});
