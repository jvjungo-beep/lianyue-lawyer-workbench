import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  clearCommandDraftIfRevision,
  commandDraftId,
  commandDraftKey,
  readCommandDraft,
  writeCommandDraft,
  writeStoredCommandCards
} from './commandDraft';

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

test('命令栏迟到结果只清同版本输入，失败卡支持展开/复制/核实结果且不覆盖新输入', () => {
  const source = fs.readFileSync(new URL('./components/CaseCommandBar.tsx', import.meta.url), 'utf8');
  assert.match(source, /clearCommandDraftIfRevision\(activeKey, draftRevision, raw\)/);
  assert.match(source, /迟到结果只移除本卡片，绝不清空当前输入/);
  assert.match(source, /readStoredCommandCards<CommandCard>/);
  assert.match(source, /writeStoredCommandCards\(commandCardsKey\(cardsKey\), cards\)/);
  assert.match(source, /cardsKey !== activeKey/);
  assert.match(source, /verifiedNotFound/);
  assert.match(source, /const next = prev\.filter\(\(item\) => item\.id !== card\.id\)/);
  assert.match(source, /本次请求未完成/);
  assert.match(source, /展开/);
  assert.match(source, /复制/);
  assert.match(source, /核实结果/);
  assert.match(source, /operationId: `cmd:\$\{crypto\.randomUUID\(\)\}`/);
  assert.match(source, /切案或切会话/);
  assert.match(source, /commandDraftKey\(ownerKey, caseId, threadId\)/);
  // 旧的「await 后无条件清空当前输入」已被移除。
  assert.doesNotMatch(source, /await onCommand\(text[\s\S]{0,200}setInput\(''\)/);
  // 中文输入法组词期间回车不得提交。
  assert.match(source, /event\.nativeEvent\.isComposing \|\| event\.keyCode === 229/);
  // 既有深度思考开关字面量仍保留（既有测试依赖）。
  assert.match(source, /const \[deepThinking, setDeepThinking\] = useState\(false\)/);
});

test('A5 命令卡按分支只读核实，查不到也不自动换号重发；仅确证未执行才允许原号原载荷重试', () => {
  const source = fs.readFileSync(new URL('./components/CaseCommandBar.tsx', import.meta.url), 'utf8');
  assert.match(source, /api\.getTaskByOperation\(card\.operationId\)/);
  assert.match(source, /taskStarted: true/);
  assert.match(source, /核实结果/);
  assert.match(source, /按原请求重试/);
  assert.match(source, /operationId: card\.operationId/);
  const verifySource = source.slice(source.indexOf('const verifyAndRetry'), source.indexOf('const retryOriginal'));
  assert.doesNotMatch(verifySource, /crypto\.randomUUID|operationId: `cmd:/);
  assert.doesNotMatch(source, /resendAsNew|verifyCard|retryCard/);
  assert.doesNotMatch(source, /getCollabOperation\(card\.operationId\)/);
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

test('R06 待发卡先持久化再清草稿，缺主体旧卡不混入当前会话，失败卡存储失败保留原文', () => {
  const source = fs.readFileSync(new URL('./components/CaseCommandBar.tsx', import.meta.url), 'utf8');
  assert.match(source, /const cardSaved = writeStoredCommandCards\(commandCardsKey\(activeKey\), nextCards\)/);
  assert.match(source, /if \(cardSaved && latestInputRef\.current === raw\)/);
  assert.match(source, /card\.key === activeKey/);
  assert.match(source, /card\.caseId === caseId/);
  assert.match(source, /card\.threadId \|\| 'default'\) === \(threadId \|\| 'default'\)/);
  assert.match(source, /失败卡未能写入本机存储/);
  assert.match(source, /setInput\(card\.rawInput\)/);
  assert.match(source, /clearCommandDraftIfRevision\(card\.key, card\.draftRevision, card\.rawInput\)/);
  assert.match(source, /未送达可按原意图|原稿仍保留在输入框/);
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
