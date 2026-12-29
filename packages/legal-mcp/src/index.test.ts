import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

process.env.LITIGATION_CASE_ID = 'case_fixed_test';
process.env.LITIGATION_API_BASE = 'http://127.0.0.1:65535';

const { resolveCaseId, server } = await import('./index.js');
const client = new Client({ name: 'legal-mcp-test', version: '1.0.0' });
const originalFetch = globalThis.fetch;
const requests: Array<{ url: string; init?: RequestInit }> = [];

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.endsWith('/api/cases/case_fixed_test/documents')) {
      return json({ documents: [{ id: 'doc_fixed', caseId: 'case_fixed_test' }] });
    }
    if (url.includes('/api/documents/doc_fixed/pages')) return json({ pages: [{ pageNumber: 1, text: 'mock' }] });
    if (url.endsWith('/api/documents/doc_fixed/move')) return json({ ok: true });
    if (url.endsWith('/api/cases/case_fixed_test')) return json({ profile: { caseId: 'case_fixed_test' } });
    if (url.endsWith('/api/cases/case_fixed_test/profile')) return json({ profile: { caseId: 'case_fixed_test' } });
    if (url.endsWith('/api/cases/case_fixed_test/todos-logs/snapshot')) {
      return json({ caseId: 'case_fixed_test', deadlines: [{ id: 'dl_1' }], logs: [{ id: 'log_1' }] });
    }
    if (url.endsWith('/api/cases/case_fixed_test/todos-logs/batch')) {
      return json({ ok: true, caseId: 'case_fixed_test', applied: [{ index: 0, op: 'create_deadline', id: 'dl_2', summary: 'ok' }] });
    }
    if (url.endsWith('/api/cases/case_fixed_test/todos-logs/delete')) {
      return json({ code: 'APPROVAL_REQUIRED', approvalId: 'appr_123', items: [{ kind: 'deadline', id: 'dl_1', title: '开庭' }] }, 409);
    }
    if (url.endsWith('/api/team-collab/status')) {
      return json({ mode: 'local', configured: true, degraded: false });
    }
    if (url.endsWith('/api/team-collab/log-export-preview')) {
      return json({ error: { code: 'V2_AGENT_DISABLED', message: '个人空间日志未开放旧导出或 Agent/MCP 预览' } }, 403);
    }
    return json({ ok: true });
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

after(async () => {
  await client.close();
  await server.close();
  globalThis.fetch = originalFetch;
});

function resultText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content || [];
  return content.map((item) => item.text || '').join('\n');
}

test('所有 caseId 工具都锁定启动案件，显式跨案不会发送请求', async () => {
  assert.equal(resolveCaseId(), 'case_fixed_test');
  assert.equal(resolveCaseId('case_fixed_test'), 'case_fixed_test');
  assert.throws(() => resolveCaseId('case_other'), /不能切换案件/);

  const calls = [
    ['get_case_profile', { caseId: 'case_other' }],
    ['list_case_tree', { caseId: 'case_other' }],
    ['search_case_evidence', { caseId: 'case_other', query: '合同' }],
    ['update_case_profile', { caseId: 'case_other', court: '不应写入' }],
    ['generate_evidence_list_docx', { caseId: 'case_other', entries: [] }],
    ['export_case_work_logs', { caseId: 'case_other' }],
    ['list_case_todos_and_logs', { caseId: 'case_other' }],
    ['batch_manage_case_todos', { caseId: 'case_other', operations: [{ op: 'create_deadline', eventType: '开庭', title: '越权', eventDate: '2026-12-20' }] }],
    ['batch_manage_case_logs', { caseId: 'case_other', operations: [{ op: 'create_log', date: '2026-12-20', content: '越权' }] }],
    ['request_delete_case_todos_or_logs', { caseId: 'case_other', deadlineIds: ['dl_other'] }]
  ] as const;
  for (const [name, args] of calls) {
    const beforeCount = requests.length;
    const result = await client.callTool({ name, arguments: args });
    assert.equal((result as { isError?: boolean }).isError, true, name);
    assert.match(resultText(result), /不能切换案件/);
    assert.equal(requests.length, beforeCount, `${name} 不得发出跨案请求`);
  }

  const allowed = await client.callTool({ name: 'get_case_profile', arguments: { caseId: 'case_fixed_test' } });
  assert.notEqual((allowed as { isError?: boolean }).isError, true);
  assert.equal(requests.at(-1)?.url.endsWith('/api/cases/case_fixed_test'), true);
});

test('docId 读取和移动先核固定案件，其他案件无读写请求', async () => {
  for (const [name, args] of [
    ['read_document_pages', { docId: 'doc_other', startPage: 1 }],
    ['classify_and_move_file', { docId: 'doc_other', targetFolderPath: '05_办案工作底稿' }]
  ] as const) {
    requests.length = 0;
    const result = await client.callTool({ name, arguments: args });
    assert.equal((result as { isError?: boolean }).isError, true, name);
    assert.match(resultText(result), /不属于固定/);
    assert.equal(requests.length, 1, '只允许固定案件 documents 核验');
    assert.match(requests[0].url, /\/api\/cases\/case_fixed_test\/documents$/);
    assert.equal(requests.some((entry) => /\/pages|\/move/.test(entry.url)), false);
  }
});

test('固定案件内的 docId 可读取和移动，并携带工作台标识', async () => {
  requests.length = 0;
  const read = await client.callTool({ name: 'read_document_pages', arguments: { docId: 'doc_fixed', startPage: 1 } });
  assert.notEqual((read as { isError?: boolean }).isError, true);
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /\/api\/documents\/doc_fixed\/pages\?startPage=1$/);

  requests.length = 0;
  const moved = await client.callTool({
    name: 'classify_and_move_file',
    arguments: { docId: 'doc_fixed', targetFolderPath: '05_办案工作底稿', reason: 'mock' }
  });
  assert.notEqual((moved as { isError?: boolean }).isError, true);
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /\/api\/documents\/doc_fixed\/move$/);
  assert.equal((requests[1].init?.headers as Record<string, string>)['X-Litigation-Workbench'], '1');
  assert.equal(JSON.parse(String(requests[1].init?.body)).archiveReason, 'mock');
});

test('待办与日志批量工具锁定固定案件且正确处理删除确认 409 响应', async () => {
  requests.length = 0;
  const snap = await client.callTool({ name: 'list_case_todos_and_logs', arguments: {} });
  assert.notEqual((snap as { isError?: boolean }).isError, true);
  assert.match(requests.at(-1)?.url || '', /\/api\/cases\/case_fixed_test\/todos-logs\/snapshot$/);

  const todoBatch = await client.callTool({
    name: 'batch_manage_case_todos',
    arguments: {
      operations: [{ op: 'create_deadline', eventType: '开庭', title: '二审开庭', eventDate: '2026-12-22' }]
    }
  });
  assert.notEqual((todoBatch as { isError?: boolean }).isError, true);
  assert.match(requests.at(-1)?.url || '', /\/api\/cases\/case_fixed_test\/todos-logs\/batch$/);

  const logBatch = await client.callTool({
    name: 'batch_manage_case_logs',
    arguments: {
      operations: [{ op: 'create_log', date: '2026-12-07', content: '整理全案证据' }]
    }
  });
  assert.notEqual((logBatch as { isError?: boolean }).isError, true);

  const delReq = await client.callTool({
    name: 'request_delete_case_todos_or_logs',
    arguments: { deadlineIds: ['dl_1'], reason: '律师确认移除重复项' }
  });
  assert.notEqual((delReq as { isError?: boolean }).isError, true);
  assert.match(resultText(delReq), /APPROVAL_REQUIRED/);
  assert.match(resultText(delReq), /appr_123/);
});


test('M2.4 V2 个人空间未开放 Agent/MCP 导出：工具被拒绝，响应零内部标记', async () => {
  const marker = '内部测试标记-绝不出现在-MCP-A1';
  for (const name of ['export_case_work_logs', 'preview_case_work_logs'] as const) {
    const result = await client.callTool({ name, arguments: { caseId: 'case_fixed_test' } });
    assert.equal((result as { isError?: boolean }).isError, true, name);
    const text = resultText(result);
    assert.match(text, /V2_AGENT_DISABLED|403|个人空间/);
    assert.equal(text.includes(marker), false, `${name} 不得泄露内部正文标记`);
  }
});

test('批量删除转发固定案与所见版本，有号和无号重放相同载荷，绝不转发人工凭证', async () => {
  const name = 'request_delete_case_todos_or_logs';
  for (const operationId of ['batch-1', undefined]) {
    const args = { deadlineIds: ['dl_1'], deadlineTargets: [{ deadlineId: 'dl_1', expectedUpdatedAt: 'v1', confirmationToken: 'not-allowed' }], operationId };
    const calls = requests.length;
    for (let i = 0; i < 2; i++) {
      const res = await client.callTool({ name, arguments: args });
      assert.equal(JSON.parse(resultText(res)).approvalId, 'appr_123');
      const request = requests.at(-1)!;
      assert.ok(request.url.endsWith('/api/cases/case_fixed_test/todos-logs/delete'));
      const body = JSON.parse(String(request.init?.body));
      assert.equal(body.operationId, operationId);
      assert.deepEqual(body.deadlineTargets, [{ deadlineId: 'dl_1', expectedUpdatedAt: 'v1' }]);
      assert.equal(new Headers(request.init?.headers).has('x-litigation-direct-user'), false);
      assert.ok(request.init?.signal);
    }
    assert.equal(requests.length, calls + 2);
    assert.equal(requests[calls].init?.body, requests[calls + 1].init?.body);
  }
});
