import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';

test('检查案卷目录调用只读核对接口，重新定位带新路径与人工指认标记', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    if (String(input).includes('/relocate')) {
      return Response.json({ ok: true, caseId: 'case_1', rootPath: '/new', preserved: {} });
    }
    return Response.json({ checkedCount: 1, removed: [], preservedWithoutPath: [], unmountedSkipped: 0, items: [], checkedAt: '', cases: [] });
  };
  try {
    await api.reconcileCases();
    await api.relocateCase('case_1', { newPath: '/new/dir', expectedKeyVersion: 1, acknowledgeManual: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    { url: '/api/cases/reconcile', method: 'POST', body: undefined },
    {
      url: '/api/cases/case_1/relocate',
      method: 'POST',
      body: { newPath: '/new/dir', expectedKeyVersion: 1, acknowledgeManual: true }
    }
  ]);
});

test('移出必须先取影响清单，再带摘要与确认提交', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    return Response.json({ digest: 'digest-1', ok: true });
  };
  try {
    await api.previewDismissImpact('case_1');
    await api.dismissCase('case_1', { impactDigest: 'digest-1', confirmed: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    { url: '/api/cases/case_1/dismiss-impact', method: 'GET', body: undefined },
    {
      url: '/api/cases/case_1/dismiss',
      method: 'POST',
      body: { impactDigest: 'digest-1', confirmed: true }
    }
  ]);
});

test('界面用语为「检查案卷目录」，结果面板展示状态、候选、重新定位与稍后核对', () => {
  const grid = fs.readFileSync(new URL('./components/CaseCardGrid.tsx', import.meta.url), 'utf8');
  assert.match(grid, /检查案卷目录/);
  assert.doesNotMatch(grid, /核对同步/);
  assert.doesNotMatch(grid, /清理了 \$\{res\.removed\.length\} 个/);
  const panel = fs.readFileSync(new URL('./components/CaseReconcilePanel.tsx', import.meta.url), 'utf8');
  for (const label of ['位置变化', '上级失联', '无权限', '多个候选', '待手工定位']) {
    assert.match(panel, new RegExp(label));
  }
  assert.match(panel, /重新定位到此目录/);
  assert.match(panel, /稍后核对/);
  assert.match(panel, /核对只检查位置，不改动任何登记或文件/);
  assert.match(panel, /确认指认并重新定位/);

  const info = fs.readFileSync(new URL('./components/CaseInfoPanel.tsx', import.meta.url), 'utf8');
  assert.match(info, /移出影响清单（第 1 步，共 2 步）/);
  assert.match(info, /最终确认移出平台（第 2 步，共 2 步）/);
  assert.match(info, /api\.previewDismissImpact\(profile\.caseId\)/);
  assert.match(info, /onDismissCase\(\{ impactDigest: dismissImpact\.digest \}\)/);
  assert.match(info, /是否改名/);
});

test('P0-02 批量移出只提交确认页冻结的逐案摘要，弹窗先展示影响清单再确认', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return Response.json({ dismissed: [], skipped: [] });
  };
  try {
    await api.bulkDismissCases([{ caseId: 'case_1', impactDigest: 'digest-frozen', confirmed: true }]);
    await assert.rejects(
      () => (api.bulkDismissCases as unknown as (items: unknown[]) => Promise<unknown>)([]),
      /二次确认/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 1, '提交函数不得临时代拉影响清单');
  assert.equal(calls[0].url, '/api/case-audit/bulk-dismiss');
  assert.deepEqual(calls[0].body, {
    caseIds: ['case_1'],
    confirmations: [{ caseId: 'case_1', impactDigest: 'digest-frozen', confirmed: true }]
  });
  const bulkModal = fs.readFileSync(new URL('./components/BulkCaseActionModal.tsx', import.meta.url), 'utf8');
  assert.match(bulkModal, /api\.previewDismissImpact/);
  assert.match(bulkModal, /impactDigest: impactsById\.get\(item\.id\)!\.digest/);
  assert.match(bulkModal, /正在读取每案最新影响清单/);
  const suspectModal = fs.readFileSync(new URL('./components/SuspectDismissModal.tsx', import.meta.url), 'utf8');
  assert.match(suspectModal, /previewSelected/);
  assert.match(suspectModal, /api\.previewDismissImpact\(caseId\)/);
  assert.match(suspectModal, /impactDigest: impact\.digest/);
});


test('A1 首页挂载的批量移出弹窗未打开时返回空，不渲染全屏遮罩', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { BulkCaseActionModal } = await import('./components/BulkCaseActionModal');
  const html = renderToStaticMarkup(createElement(BulkCaseActionModal, {
    open: false,
    action: null,
    cases: [],
    onClose: () => undefined,
    onConfirm: (async () => ({ ok: true, physicalFilesUntouched: true, dismissed: [], skipped: [] })) as never
  }));
  assert.equal(html, '', '未打开 modal 不得输出全屏遮罩');
});
