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

test('本机移出影响清单仍可只读预览，直连提交一次确认即可', async () => {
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
    await api.dismissCase('case_1', { confirmed: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    { url: '/api/cases/case_1/dismiss-impact', method: 'GET', body: undefined },
    {
      url: '/api/cases/case_1/dismiss',
      method: 'POST',
      body: { confirmed: true }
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
  assert.match(info, /确认移出平台/);
  assert.doesNotMatch(info, /第 1 步|第 2 步/);
  assert.match(info, /api\.previewDismissImpact\(profile\.caseId\)/);
  assert.match(info, /await onDismissCase\(dismissImpact\.digest\)/);
  assert.match(info, /是否改名/);
});

test('本机批量移出弹窗一次确认后提交 caseIds，不再并发拉取/冻结逐案摘要', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return Response.json({ dismissed: [], skipped: [] });
  };
  try {
    await api.bulkDismissCases(['case_1']);
    await assert.rejects(
      () => (api.bulkDismissCases as unknown as (items: unknown[]) => Promise<unknown>)([]),
      /二次确认/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 1, '提交函数不得临时代拉影响清单');
  assert.equal(calls[0].url, '/api/case-audit/bulk-dismiss');
  assert.deepEqual(calls[0].body, { caseIds: ['case_1'], confirmed: true });
  const bulkModal = fs.readFileSync(new URL('./components/BulkCaseActionModal.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(bulkModal, /api\.previewDismissImpact/);
  assert.doesNotMatch(bulkModal, /impactDigest/);
  assert.match(bulkModal, /只删除平台登记与索引，案卷材料原件不删除、不移动/);
  assert.match(bulkModal, /onConfirm\(close \? undefined : cases\.map\(\(item\) => item\.id\)\)/);
  const suspectModal = fs.readFileSync(new URL('./components/SuspectDismissModal.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(suspectModal, /previewDismissImpact|impactDigest/);
  assert.match(suspectModal, /api\.bulkDismissCases\(selectedIds\)/);
  assert.match(suspectModal, /只删平台登记与索引/);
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
