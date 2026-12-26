import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  clearCommandDraftIfRevision,
  commandDraftId,
  commandDraftKey,
  readCommandDraft,
  writeCommandDraft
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

test('命令栏迟到结果只清同版本输入，失败卡支持展开/复制/核实并重试且不覆盖新输入', () => {
  const source = fs.readFileSync(new URL('./components/CaseCommandBar.tsx', import.meta.url), 'utf8');
  assert.match(source, /clearCommandDraftIfRevision\(activeKey, draftRevision\)/);
  assert.match(source, /迟到结果只移除本卡片，绝不清空当前输入/);
  assert.match(source, /readStoredCommandCards<CommandCard>/);
  assert.match(source, /writeStoredCommandCards\(commandCardsKey\(cardsKey\), cards\)/);
  assert.match(source, /cardsKey !== activeKey/);
  assert.match(source, /verifiedNotFound/);
  assert.match(source, /setCards\(\(prev\) => prev\.filter\(\(item\) => item\.id !== card\.id\)\)/);
  assert.match(source, /本次请求未完成/);
  assert.match(source, /展开/);
  assert.match(source, /复制/);
  assert.match(source, /核实并重试/);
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

test('A5 命令卡核实并重试直接按操作号查任务，未启动才换新号重发，不走团队协作操作查询（远程不 403）', () => {
  const source = fs.readFileSync(new URL('./components/CaseCommandBar.tsx', import.meta.url), 'utf8');
  assert.match(source, /api\.getTaskByOperation\(card\.operationId\)/);
  assert.match(source, /operationId: `cmd:\$\{crypto\.randomUUID\(\)\}`/);
  assert.match(source, /taskStarted: true/);
  assert.match(source, /核实并重试/);
  assert.doesNotMatch(source, /resendAsNew|verifyCard|retryCard/);
  assert.doesNotMatch(source, /getCollabOperation\(card\.operationId\)/);
});
