import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';
import { setWorkbenchCsrfToken } from './api/client';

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


test('M2.4 个人空间 V2 导出 API 与界面边界：预览/生成/补图分开、默认不对客、不含内部标记', async () => {
  setWorkbenchCsrfToken('synthetic-workbench-csrf-token-0123456789');
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown; headers?: Record<string, string> }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input), method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: (init?.headers || {}) as Record<string, string>
    });
    if (String(input).endsWith('/api/team-collab/v2/log-export-preview')) {
      return Response.json({ plan: { planId: 'v2-plan', manifestDigest: 'digest-v2', entryCount: 1, entries: [] } });
    }
    return Response.json({ wordDocument: { id: 'doc-v2' }, timelineDocument: null, entryCount: 1, state: 'partial', warning: 'Word 已生成' });
  };
  try {
    await api.previewWorkLogV2Export({
      profileId: 'profile-a', purpose: 'client_report', destinationId: 'case-client-report:case-1', caseId: 'case-1'
    });
    await api.executeWorkLogV2Export('case-1', {
      profileId: 'profile-a', operationId: 'op-v2', planId: 'v2-plan', confirmedManifestDigest: 'digest-v2',
      confirmedEntries: [{ logId: 'log-visible', included: true, clientContent: '对客文本' }]
    });
    await api.retryWorkLogV2ExportTimeline('case-1', { profileId: 'profile-a', operationId: 'op-v2', planId: 'v2-plan' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls.map((call) => [call.method, call.url]), [
    ['POST', '/api/team-collab/v2/log-export-preview'],
    ['POST', '/api/cases/case-1/logs/export-v2'],
    ['POST', '/api/cases/case-1/logs/export-v2/timeline']
  ]);
  assert.equal((calls[0]!.body as { profileId: string }).profileId, 'profile-a');
  assert.equal((calls[1]!.body as { confirmedManifestDigest: string }).confirmedManifestDigest, 'digest-v2');
  assert.equal((calls[1]!.body as { confirmedEntries: unknown[] }).confirmedEntries.length, 1);
  assert.equal(calls.every((call) => call.headers?.['X-Litigation-CSRF-Token'] === 'synthetic-workbench-csrf-token-0123456789'), true,
    'P1-B：V2 导出 API 必须携带页面级 CSRF 令牌（HttpOnly Cookie 由浏览器自动携带）');

  const controls = fs.readFileSync(new URL('./components/CaseLogExportControls.tsx', import.meta.url), 'utf8');
  assert.match(controls, /个人空间 V2 日志默认不对客/);
  assert.match(controls, /已改为不可对客后旧计划立即失效/);
  // P2-5：按钮在存在 V2 分区时实际调用 V2 预览/生成/补图接口，而非仅文案提示。
  assert.match(controls, /previewWorkLogV2Export/);
  assert.match(controls, /executeWorkLogV2Export/);
  assert.match(controls, /retryWorkLogV2ExportTimeline/);
  assert.match(controls, /\.lhb 新格式打包尚未实施/);
  // P1-C：存在 V2 个人同步分区时即使旧 customerExport 为空也必须允许预览导出客户版。
  assert.match(controls, /\(!hasCustomerLogs && !personalV2ProfileId\) \|\| Boolean\(busy\)/);
  assert.match(controls, /\(!hasCustomerLogs && !personalV2ProfileId\) \|\| busy/);
  const backup = fs.readFileSync(new URL('./components/LogBackupSettings.tsx', import.meta.url), 'utf8');
  assert.match(backup, /个人空间 V2 备份须同时具备 read、history、view_deleted、log_backup 权限/);
  assert.match(backup, /清单不含凭据、草稿、未决与原始整批/);
  assert.match(backup, /V2 备份清单预览请在该案件/);
  assert.match(backup, /\.lhb 新格式打包尚未实施/);
  const sharedMcp = fs.readFileSync(new URL('../../../packages/legal-mcp/src/index.ts', import.meta.url), 'utf8');
  assert.match(sharedMcp, /AI 不得代为确认/);
  assert.doesNotMatch(controls, /内部测试标记/);
});
