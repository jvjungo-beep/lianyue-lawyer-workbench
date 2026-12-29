import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';
import { setWorkbenchCsrfToken } from './api/client';
import { buildDeadlineCompletion, deadlineCompletionReceiptMessage, isDeadlineCompletionReceiptVerified } from './deadlineCompletion';

const deadline: any = { id: 'd1', caseId: 'case-a', eventType: '其他', title: '当前', eventDate: '2026-12-29', status: 'pending', updatedAt: 'v1', createdAt: 't' };

test('两处办结共用冻结载荷，只有标题无日期先展开核对且零提交', () => {
  assert.deepEqual(buildDeadlineCompletion({ deadline, result: '', next: { title: '', eventDate: '' }, operationId: 'op1' }).payload, { expectedUpdatedAt: 'v1', operationId: 'op1' });
  const blocked = buildDeadlineCompletion({ deadline, result: '备注', next: { title: '联系书记员', eventDate: '' }, operationId: 'op1' });
  assert.equal(blocked.kind, 'review');
  assert.match(blocked.reason || '', /选择日期/);
  assert.equal('payload' in blocked, false);
  assert.throws(() => buildDeadlineCompletion({ deadline, result: '', next: { title: '', eventDate: '2026-02-30' }, operationId: 'op1' }), /有效日期/);
  const dateOnly = buildDeadlineCompletion({ deadline, result: '已交原件', next: { title: '', eventDate: '2028-02-29' }, operationId: 'op1' });
  assert.deepEqual(dateOnly.payload?.next, { eventType: '其他', title: '后续跟进', eventDate: '2028-02-29' });
  assert.equal(dateOnly.payload?.result, '已交原件');
  assert.equal(dateOnly.payload?.operationId, 'op1');
});

test('办结回执如实区分 committed、partial 与 unknown', () => {
  const completed: any = { completed: { id: 'd1', status: 'done' }, next: { title: '联系书记员' }, operationId: 'op1', state: 'committed' };
  assert.equal(deadlineCompletionReceiptMessage(completed, true), '已办结，备注已保存，已创建下一节点《联系书记员》');
  assert.equal(deadlineCompletionReceiptMessage({ ...completed, next: undefined, state: 'partial' }, false), '当前项已办结，下一节点待到总控核实');
  assert.match(deadlineCompletionReceiptMessage({ ...completed, next: undefined, state: 'unknown' }, false), /结果待核实/);
  assert.match(deadlineCompletionReceiptMessage({ ...completed, next: undefined, state: 'unknown' }, false), /op1/);
  assert.equal(isDeadlineCompletionReceiptVerified(completed, 'd1'), true);
  assert.equal(isDeadlineCompletionReceiptVerified({ ...completed, completed: { id: 'other', status: 'done' } }, 'd1'), false);
  assert.equal(isDeadlineCompletionReceiptVerified({ ...completed, completed: undefined }, 'd1'), false);
});

test('办结回查使用原 deadlineId 与 operationId 的只读 GET', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method?: string; body?: unknown; csrf?: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body, csrf: new Headers(init?.headers).get('x-litigation-csrf-token') || undefined });
    return Response.json({ state: 'committed', operationId: 'op/1', completed: { id: 'shared 1' } });
  };
  setWorkbenchCsrfToken('12345678901234567890');
  try {
    const result = await api.getDeadlineCompletion('shared 1', 'op/1');
    assert.equal(result.state, 'committed');
    await api.deleteDeadline('shared 1', { expectedUpdatedAt: 'v1', confirmed: true, targetDigest: 'd', confirmationToken: 't' });
  } finally {
    setWorkbenchCsrfToken('');
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls.map((call) => [call.url, call.method, call.csrf]), [
    ['/api/deadlines/shared%201/completions/op%2F1', undefined, '12345678901234567890'],
    ['/api/deadlines/shared%201', 'DELETE', '12345678901234567890']
  ]);
});
