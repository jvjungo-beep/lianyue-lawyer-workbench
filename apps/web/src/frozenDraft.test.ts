import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';
import { createFrozenWriter } from './frozenDraft';

test('冻结卡在提交前写入私有草稿，后续阶段沿用同操作号与原始引用', async () => {
  const originalPut = api.putPrivateDraft;
  const originalGet = api.getPrivateDraft;
  const originalWindow = (globalThis as any).window;
  const writes: any[] = [];
  (globalThis as any).window = { dispatchEvent: () => true };
  (api as any).getPrivateDraft = async () => { throw new Error('不存在'); };
  (api as any).putPrivateDraft = async (id: string, input: any) => {
    writes.push({ id, input });
    return { draft: { ...input, draftId: id, version: writes.length, updatedAt: 't1' } };
  };
  try {
    const write = createFrozenWriter({ operationId: 'op-a', caseId: 'case-a', threadId: 'default', originTab: 'assistant',
      text: '原指令', rawInput: '原指令', referencedDocIds: ['doc-a'], skillId: 'case-qa', draftVersion: 1,
      draftId: 'draft-a', phase: 'routing' });
    await write();
    await write({ phase: 'submitting' });
    assert.equal(writes.length, 2);
    assert.equal(writes[0].input.operationId, 'op-a');
    assert.equal(writes[0].input.payload.phase, 'routing');
    assert.equal(writes[1].input.payload.phase, 'submitting');
    assert.deepEqual(writes[1].input.payload.referencedDocIds, ['doc-a']);
    assert.equal(writes[1].input.expectedVersion, 1);
  } finally {
    (api as any).putPrivateDraft = originalPut;
    (api as any).getPrivateDraft = originalGet;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
  }
});

test('恢复原冻结卡重试先读取服务端版本，不用 expectedVersion=0 覆盖旧卡', async () => {
  const originalPut = api.putPrivateDraft;
  const originalGet = api.getPrivateDraft;
  const originalWindow = (globalThis as any).window;
  (globalThis as any).window = { dispatchEvent: () => true };
  let expectedVersion = -1;
  const card: any = { operationId: 'op-resume', caseId: 'case-a', threadId: 'default', originTab: 'assistant',
    text: '原指令', rawInput: '原指令', referencedDocIds: [], draftVersion: 1, draftId: 'draft-a', phase: 'routing' };
  (api as any).getPrivateDraft = async () => ({ draft: { ...card, draftId: 'frozen-op-resume', kind: 'command-frozen',
    subjectKey: JSON.stringify([['caseId', 'case-a'], ['operationId', 'op-resume'], ['originTab', 'assistant'], ['threadId', 'default']]),
    version: 4, payload: card, operationId: 'op-resume', state: 'editing', updatedAt: 't1' } });
  (api as any).putPrivateDraft = async (_id: string, input: any) => {
    expectedVersion = input.expectedVersion;
    return { draft: { ...input, draftId: _id, version: 5, updatedAt: 't2' } };
  };
  try {
    await createFrozenWriter(card, true)({ phase: 'submitting' });
    assert.equal(expectedVersion, 4);
  } finally {
    (api as any).putPrivateDraft = originalPut;
    (api as any).getPrivateDraft = originalGet;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
  }
});
