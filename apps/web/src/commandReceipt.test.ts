import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCommandReceipt } from './commandReceipt';

test('证据核实只读原操作，不查聊天也不重生成；空结果仍待核实', async () => {
  const calls: string[] = [];
  const result = await verifyCommandReceipt({ kind: 'evidence-list', caseId: 'case-a', operationId: 'op1' }, {
    getTask: async () => { calls.push('chat'); return null; },
    getEvidence: async () => { calls.push('evidence-get'); return { state: 'committed', receipt: { documentId: 'doc1' } } as any; },
    getCaseCreate: async () => { calls.push('case-create'); return { state: 'unknown' }; }
  });
  assert.equal(result.state, 'committed');
  assert.deepEqual(calls, ['evidence-get']);
  const unknown = await verifyCommandReceipt({ kind: 'evidence-list', caseId: 'case-a', operationId: 'missing' }, {
    getTask: async () => null,
    getEvidence: async () => ({ state: 'not_found', canRetry: false } as any),
    getCaseCreate: async () => ({ state: 'unknown' })
  });
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.canRetry, false);
});

test('旧卡、无号、异案和无法证明未发布的操作都不给出重试许可', async () => {
  const calls: string[] = [];
  const card = { kind: 'evidence-list' as const, caseId: 'A', operationId: 'op', requestBody: { operationId: 'op', documentIds: ['doc-1'] } };
  const check = async (input: typeof card | Omit<typeof card, 'requestBody'>, data: object) => verifyCommandReceipt(input, {
    getTask: async () => assert.fail('证据不能按聊天核实'),
    getCaseCreate: async () => assert.fail('证据不能按建案核实'),
    getEvidence: async (caseId, operationId) => {
      calls.push(operationId);
      return { caseId, operationId, state: 'not_applied', canRetry: true, ...data };
    }
  });
  assert.equal((await check({ ...card, operationId: '' }, {})).canRetry, false);
  assert.deepEqual(calls, []);
  assert.equal((await check({ kind: card.kind, caseId: 'A', operationId: 'op' }, {})).canRetry, false);
  for (const data of [{ caseId: 'B' }, { operationId: 'new' }, { canRetry: false },
    { state: 'publishing' }, { state: 'unknown' }, { state: 'committed' }, { state: 'not_found' }]) {
    const r = await check(card, data);
    assert.equal(r.canRetry, false);
    assert.equal(r.state, 'unknown');
  }
  const verified = await check(card, {});
  assert.equal(verified.canRetry, true);
  assert.equal(verified.state, 'not_applied');
  for (const bad of [{ caseId: 'B', documentId: 'one' }, {}, undefined]) {
    assert.equal((await check(card, { state: 'committed', receipt: bad })).state, 'unknown');
  }
});
