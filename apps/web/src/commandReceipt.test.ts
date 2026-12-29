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
