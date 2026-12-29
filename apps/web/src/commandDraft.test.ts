import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCommandDraftIfRevision,
  commandDraftId,
  commandDraftKey,
  readCommandDraft,
  writeCommandDraft,
  writeStoredCommandCards
} from './commandDraft';
import { createPrivateDraftController } from './privateDrafts';
import { freezeCommand, phaseLabel } from './caseCommandController';
import { verifyCommandReceipt } from './commandReceipt';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear() { data.clear(); },
    getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
    key(index: number) { return Array.from(data.keys())[index] ?? null; },
    removeItem(key: string) { data.delete(key); },
    setItem(key: string, value: string) { data.set(key, String(value)); }
  } as Storage;
}

test('草稿按用户、案件与会话隔离，每次输入递增版本，旧结果只清捕获版本', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const storage = memoryStorage();
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  try {
    const keyA = commandDraftKey(' lawyer-1 ', 'case-a', 'thread-1');
    const keyB = commandDraftKey('lawyer-1', 'case-b', 'thread-1');
    const keyC = commandDraftKey('lawyer-1', 'case-a', 'thread-2');
    const keyD = commandDraftKey('unattributed', 'case-a', 'thread-1');
    assert.notEqual(keyA, keyB);
    assert.notEqual(keyA, keyC);
    assert.notEqual(keyA, keyD, '未署名与署名用户空间隔离');
    assert.equal(commandDraftId('lawyer-1', 'case-a', 'thread-1'), 'command:lawyer-1:case-a:thread-1');

    const first = writeCommandDraft({ key: keyA, draftId: 'd1', ownerKey: 'lawyer-1', caseId: 'case-a', threadId: 'thread-1', text: '第一段' });
    assert.equal(first?.revision, 1);
    assert.equal(readCommandDraft(keyA)?.text, '第一段');
    const second = writeCommandDraft({ key: keyA, draftId: 'd1', ownerKey: 'lawyer-1', caseId: 'case-a', threadId: 'thread-1', text: '第二段', previous: first });
    assert.equal(second?.revision, 2);
    assert.equal(readCommandDraft(keyA)?.text, '第二段');
    assert.equal(readCommandDraft(keyB), null, '其他案件草稿不串用');
    assert.equal(readCommandDraft(keyC), null, '其他会话草稿不串用');

    // 新输入已产生新版本：旧结果（捕获版本 1）不得清除当前草稿。
    assert.equal(clearCommandDraftIfRevision(keyA, 1), false);
    assert.equal(readCommandDraft(keyA)?.revision, 2);
    assert.equal(clearCommandDraftIfRevision(keyA, 2), true);
    assert.equal(readCommandDraft(keyA), null);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('命令栏迟到结果只结清捕获版本，新输入与失败原文都保留', async () => {
  const controller = createPrivateDraftController({ kind: 'command', subjectKey: 'case-a|default', editorId: 'editor-a',
    load: async () => null,
    save: async input => ({ ...input.draft, version: input.expectedVersion + 1 }) });
  await controller.start({ text: '' });
  controller.update({ text: '原指令' });
  await controller.flush();
  const submittedRevision = controller.getState().localRevision;
  controller.setOperationId('op-accepted');
  controller.update({ text: '飞行中继续输入的新指令' });
  const settled: any[] = [];
  assert.equal(await controller.settle('submitted', submittedRevision, async (id, input) => {
    settled.push({ id, input });
    return { state: 'submitted', version: 2 };
  }), false);
  assert.deepEqual(controller.getPayload(), { text: '飞行中继续输入的新指令' });
  assert.equal(controller.getState().dirty, true);
  assert.equal(settled.length, 0, '版本已变化时不得把新输入所在的旧草稿结清');
  assert.equal(phaseLabel('failed'), '本次请求未完成');
  assert.equal(phaseLabel('submitting', true), '正在核实是否已接单');
});

test('A5 命令卡按分支只读核实，查不到不重发；仅确证未执行才允许原号原载荷重试', async () => {
  const calls: string[] = [];
  const notApplied = await verifyCommandReceipt({
    kind: 'evidence-list', caseId: 'case-a', operationId: 'op-evidence',
    requestBody: { operationId: 'op-evidence', documentIds: ['doc-a'] }
  }, {
    getTask: async () => { calls.push('unexpected-chat'); return null; },
    getEvidence: async (caseId, operationId) => { calls.push(`evidence:${caseId}:${operationId}`); return { caseId, operationId, state: 'not_applied', canRetry: true }; },
    getCaseCreate: async () => { calls.push('unexpected-create'); return { state: 'unknown' }; }
  });
  assert.equal(notApplied.canRetry, true);
  assert.deepEqual(calls, ['evidence:case-a:op-evidence']);
  const unknown = await verifyCommandReceipt({ kind: 'assistant', caseId: 'case-a', operationId: 'op-missing' }, {
    getTask: async () => null,
    getEvidence: async () => { throw new Error('不得跨分支查询'); },
    getCaseCreate: async () => { throw new Error('不得跨分支查询'); }
  });
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.canRetry, false);
  const running = await verifyCommandReceipt({ kind: 'assistant', caseId: 'case-a', operationId: 'op-running' }, {
    getTask: async () => ({ id: 'task-a', status: 'running' }),
    getEvidence: async () => { throw new Error('不得跨分支查询'); },
    getCaseCreate: async () => { throw new Error('不得跨分支查询'); }
  });
  assert.equal(running.taskId, 'task-a');
  assert.equal(running.canRetry, false);
});

test('R06 同案双窗各写 v1 时旧窗只能清自己的原文；存储失败返回假且不静默', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const storage = memoryStorage();
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  try {
    const key = commandDraftKey('lawyer-1', 'case-a', 'thread-1');
    const a = writeCommandDraft({ key, draftId: 'd1', ownerKey: 'lawyer-1', caseId: 'case-a', threadId: 'thread-1', text: '甲窗第一段' });
    const b = writeCommandDraft({ key, draftId: 'd1', ownerKey: 'lawyer-1', caseId: 'case-a', threadId: 'thread-1', text: '乙窗第一段' });
    assert.equal(a?.revision, 1);
    assert.equal(b?.revision, 1, '两窗从空白各自得到 v1');
    assert.equal(clearCommandDraftIfRevision(key, 1, '甲窗第一段'), false, '旧窗不得清除乙窗的不同原文');
    assert.equal(readCommandDraft(key)?.text, '乙窗第一段');
    assert.equal(clearCommandDraftIfRevision(key, 1, '乙窗第一段'), true);
    assert.equal(readCommandDraft(key), null);

    const originalSetItem = storage.setItem;
    (storage as { setItem: Storage['setItem'] }).setItem = () => { throw new Error('QuotaExceeded'); };
    assert.equal(writeStoredCommandCards('cards-key', [{ id: 'c1' }]), false, '写卡失败必须可感知');
    (storage as { setItem: Storage['setItem'] }).setItem = originalSetItem;
    assert.equal(writeStoredCommandCards('cards-key', [{ id: 'c1' }]), true);
  } finally {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('R06 冻结卡只含本次请求字段，存储失败保留原文和 dirty 状态', async () => {
  const frozen = freezeCommand({ operationId: 'op-1', caseId: 'case-a', threadId: 'default', originTab: 'assistant',
    text: '冻结指令', rawInput: '冻结指令', referencedDocIds: ['doc-a'], skillId: 'case-qa', draftVersion: 3,
    draftId: 'draft-a', phase: 'routing', sourceVersions: { 'doc-a': 'sha-a' } });
  assert.deepEqual(frozen.referencedDocIds, ['doc-a']);
  assert.equal(frozen.skillId, 'case-qa');
  assert.equal((frozen as any).externalReferences, undefined);
  const controller = createPrivateDraftController({ kind: 'command', subjectKey: 'case-a|default', editorId: 'editor-a',
    load: async () => null,
    save: async () => { throw new Error('存储不可用'); } });
  await controller.start({ text: '' });
  controller.update({ text: frozen.rawInput });
  await controller.flush();
  assert.equal(controller.getState().dirty, true);
  assert.equal(controller.getState().memoryOnly, true);
  assert.equal(controller.getPayload().text, '冻结指令');
});

test('A5 证据只回查原卡，显式重试冻结版本，迟到结果不清新文字', async t => {
  const { verifyCommandReceipt, retryEvidenceList } = await import('./commandReceipt');
  const { api } = await import('./api');
  const card = { kind: 'evidence-list' as const, caseId: '原案', operationId: 'op-1',
    requestBody: { operationId: 'op-1', documentIds: ['one'], sourceVersions: [{ docId: 'one', sha256: 'a'.repeat(64) }] } };
  const actions: string[] = [];
  const deps = {
    getTask: async () => assert.fail('不查询聊天'),
    getCaseCreate: async () => assert.fail('不查询建案'),
    getEvidence: async (caseId: string, operationId: string) => {
      actions.push('GET');
      return { caseId, operationId, state: 'not_applied', canRetry: true };
    }
  };
  const originalWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { localStorage: memoryStorage() };
  try {
    const key = commandDraftKey('lawyer-1', '原案', 'thread-1');
    const save = (text: string) => writeCommandDraft({ key, draftId: 'd', ownerKey: 'lawyer-1', caseId: '原案', threadId: 'thread-1', text });
    save('清单');
    const late = verifyCommandReceipt(card, deps);
    save('正在输入的新文字');
    const verified = await late;
    assert.deepEqual(actions, ['GET']);
    assert.equal(verified.canRetry, true);
    t.mock.method(api, 'generateEvidenceList', async (...args: unknown[]) => {
      actions.push('POST');
      assert.deepEqual(args, ['原案', ['one'], 'op-1', [{ docId: 'one', sha256: 'a'.repeat(64) }], true]);
      return { operationId: 'op-1', state: 'committed', receipt: { caseId: '原案', documentId: 'result' } };
    });
    await assert.rejects(() => retryEvidenceList({ ...card, caseId: '别案' }, verified, api.generateEvidenceList));
    await assert.rejects(() => retryEvidenceList({ ...card, requestBody: { ...card.requestBody, documentIds: ['new'] } }, verified, api.generateEvidenceList));
    assert.deepEqual(actions, ['GET']);
    const result = await retryEvidenceList(card, verified, api.generateEvidenceList);
    assert.equal(result.receipt.documentId, 'result');
    await assert.rejects(() => retryEvidenceList(card, verified, api.generateEvidenceList));
    assert.deepEqual(actions, ['GET','POST']);
    assert.equal(readCommandDraft(key)?.text, '正在输入的新文字');
  } finally { (globalThis as { window?: unknown }).window = originalWindow; }
});
