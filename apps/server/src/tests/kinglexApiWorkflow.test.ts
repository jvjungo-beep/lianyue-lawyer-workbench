import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Frame, Page } from 'playwright-core';

const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-api-workflow-'));
process.env.KINGLEX_DATA_ROOT = privateRoot;
process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-api-cases-'));

const {
  executeOfficialFilingApi, fieldNamesFromBody, parseProjectIdFromResponse, parseWorkflowId
} = await import('../kinglexApiWorkflow.js');

const CONTRACT_FILE = path.join(privateRoot, 'api-contract.json');
const PROJECT_ID = '9000000000000000001';

function writeEntry(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://www.kinglex.cn/lawyerCenter_case_saveCase.action',
    method: 'POST', contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
    body: 'clientName=synthetic&casebrief=synthetic&acceptDate=2026-12-02',
    status: 200, response: `{"success":true,"caseId":"${PROJECT_ID}"}`, done: true,
    ...overrides
  };
}

interface MockOptions {
  origin?: string;
  frameResponses?: unknown[];
  pageResponses?: unknown[];
  frameUrl?: string;
  caseIdEdit?: string;
  dialog?: string;
}

function mockDeps(options: MockOptions = {}) {
  let frameIndex = 0;
  let pageIndex = 0;
  const frameResponses = options.frameResponses || [];
  const pageResponses = options.pageResponses || [];
  const frame = {
    url: () => options.frameUrl || 'https://www.kinglex.cn/lawyerCenter_case_centerNew.action',
    evaluate: async () => frameResponses[frameIndex++] ?? undefined,
    locator: () => ({ inputValue: async () => options.caseIdEdit || '' })
  } as unknown as Frame;
  const page = {
    url: () => options.origin || 'https://www.kinglex.cn/ui/project/contract',
    frames: () => [frame],
    mainFrame: () => frame,
    evaluate: async () => pageResponses[pageIndex++] ?? undefined,
    locator: () => ({ inputValue: async () => '' })
  } as unknown as Page;
  return {
    deps: {
      serialized: async <T>(action: (target: Page) => Promise<T>): Promise<T> => action(page),
      readDialogMessage: () => options.dialog || ''
    },
    frame, page,
    consumedFrames: () => frameIndex,
    consumedPages: () => pageIndex
  };
}

test('从官方响应与表单序列化中只提取编号和字段名', () => {
  assert.equal(parseProjectIdFromResponse(`{\\"success\\":true,\\"caseId\\":\\"${PROJECT_ID}\\"}`), PROJECT_ID);
  assert.equal(parseProjectIdFromResponse('{"code":0}'), '');
  assert.deepEqual(fieldNamesFromBody('a=1&b=2&a=3', 'application/x-www-form-urlencoded'), ['a', 'b']);
  assert.deepEqual(fieldNamesFromBody('{"b":1,"a":2}', 'application/json'), ['a', 'b']);
  assert.equal(fieldNamesFromBody('not-json', 'application/json').length, 0);
});

test('流程回查必须唯一命中同一测试标记或项目', () => {
  const record = (workId: string, raw: string) => ({ workId, workName: '立案申请', status: 1, raw });
  assert.equal(parseWorkflowId([record('WF-1', '批次 A'), record('WF-2', '批次 B')], '批次 A', ''), 'WF-1');
  assert.throws(() => parseWorkflowId([record('WF-1', '批次 A'), record('WF-2', '批次 A')], '批次 A', ''), /1 条流程|2 条流程/);
  assert.throws(() => parseWorkflowId([], '批次 A', ''), /0 条流程/);
  assert.equal(parseWorkflowId([record('WF-3', `project=${PROJECT_ID}`)], '', PROJECT_ID), 'WF-3');
});

test('首次执行由官方同源写请求学习契约，自动取得项目编号且不落业务值', async () => {
  fs.rmSync(CONTRACT_FILE, { force: true });
  const mock = mockDeps({ frameResponses: [undefined, undefined, undefined, [writeEntry()], true] });
  const outcome = await executeOfficialFilingApi(
    { caseId: 'case_12345678', step: 'save_case', marker: '测试批次 A', projectId: '' }, mock.deps
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.id, PROJECT_ID);
  assert.equal(outcome.status, 'saved');
  assert.match(outcome.evidence, /页面内同源 API/);
  const contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf-8')) as { steps: Record<string, { url: string; fieldNames: string[] }> };
  assert.equal(contract.steps.save_case.url, 'https://www.kinglex.cn/lawyerCenter_case_saveCase.action');
  assert.deepEqual(contract.steps.save_case.fieldNames, ['acceptDate', 'casebrief', 'clientName']);
  assert.doesNotMatch(fs.readFileSync(CONTRACT_FILE, 'utf-8'), /synthetic|9000000000000000001/);
  assert.equal(fs.statSync(CONTRACT_FILE).mode & 0o777, 0o600);
});

test('已有契约时直接重放页面内 API，不再触发官方按钮', async () => {
  const body = 'casebrief=synthetic&clientId=client-1';
  const mock = mockDeps({ frameResponses: [body, { status: 200, text: `{"caseId":"${PROJECT_ID}"}` }, true] });
  const outcome = await executeOfficialFilingApi(
    { caseId: 'case_12345678', step: 'save_case', marker: '测试批次 A', projectId: '' }, mock.deps
  );
  assert.equal(outcome.id, PROJECT_ID);
  assert.match(outcome.evidence, /按已学习契约重放/);
  assert.equal(mock.consumedFrames(), 3, '只做序列化、API 重放和项目详情回查');
});

test('非官方来源、失败请求和缺失回执都阻断自动登记', async () => {
  const foreign = mockDeps({ origin: 'https://evil.invalid/ui/project/contract' });
  await assert.rejects(
    () => executeOfficialFilingApi({ caseId: 'case_12345678', step: 'save_case', marker: 'A', projectId: '' }, foreign.deps),
    /只能在金助理官方站点/
  );
  fs.rmSync(CONTRACT_FILE, { force: true });
  const failed = mockDeps({ frameResponses: [undefined, undefined, undefined, [writeEntry({ status: 500 })], true] });
  await assert.rejects(
    () => executeOfficialFilingApi({ caseId: 'case_12345678', step: 'save_case', marker: 'A', projectId: '' }, failed.deps),
    /结果不明|未成功/
  );
  fs.rmSync(CONTRACT_FILE, { force: true });
  const missing = mockDeps({ frameResponses: [undefined, undefined, undefined, [writeEntry({ response: '{"success":false}' })], true] });
  await assert.rejects(
    () => executeOfficialFilingApi({ caseId: 'case_12345678', step: 'save_case', marker: 'A', projectId: '' }, missing.deps),
    /未取得官方回执编号/
  );
});

test('立案申请通过页面内流程列表独立回查唯一流程编号', async () => {
  fs.rmSync(CONTRACT_FILE, { force: true });
  const records = [{ workId: 'WF-1', workName: '立案申请', status: 1, raw: '测试批次 B' }];
  const mock = mockDeps({
    frameResponses: [undefined, [writeEntry({ url: 'https://www.kinglex.cn/v3/api/workflow/form/common/start', response: '{"code":0}' })]],
    pageResponses: [undefined, records]
  });
  const outcome = await executeOfficialFilingApi(
    { caseId: 'case_12345678', step: 'submit_case', marker: '测试批次 B', projectId: PROJECT_ID }, mock.deps
  );
  assert.equal(outcome.id, 'WF-1');
  assert.equal(outcome.status, 'pending');
  const contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf-8')) as { steps: Record<string, { url: string }> };
  assert.match(contract.steps.submit_case.url, /workflow\/form\/common\/start/);
});

test.after(() => {
  fs.rmSync(privateRoot, { recursive: true, force: true });
  fs.rmSync(process.env.CASE_STORAGE_ROOT!, { recursive: true, force: true });
});
