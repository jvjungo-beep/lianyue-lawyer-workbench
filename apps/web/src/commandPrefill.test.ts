import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommandPrefill, resolveCommandPrefill, type CommandPrefillRequest } from './commandPrefill';

const request: CommandPrefillRequest = { scopeKey: 'lawyer-a', caseId: 'case-a', channel: 'assistant', threadId: 'default', originTab: 'assistant', activationEpoch: 1, nonce: 1, text: '甲案时间轴' };

test('快捷指令完整校验目标，非空稿先预览，插入一次且取消不改版本', () => {
  assert.equal(resolveCommandPrefill(request, { scopeKey: 'lawyer-a', caseId: 'case-b', channel: 'assistant', threadId: 'default', originTab: 'assistant', activationEpoch: 1, input: '乙案原文', revision: 2 }), 'wrong_target');
  assert.equal(resolveCommandPrefill(request, { scopeKey: 'lawyer-a', caseId: 'case-a', channel: 'assistant', threadId: 'default', originTab: 'assistant', activationEpoch: 1, input: '乙案原文', revision: 2 }), 'preview');
  const inserted = applyCommandPrefill({ input: '乙案原文', revision: 2 }, request.text, 'insert', false);
  assert.equal(inserted.text, '乙案原文甲案时间轴');
  assert.equal(inserted.revision, 3);
  const cancelled = applyCommandPrefill({ input: '乙案原文', revision: 2 }, request.text, 'cancel', false);
  assert.equal(cancelled.text, '乙案原文');
  assert.equal(cancelled.revision, 2);
  assert.throws(() => applyCommandPrefill({ input: '乙案原文', revision: 2 }, request.text, 'replace', false), /确认/);
  assert.equal(applyCommandPrefill({ input: '乙案原文', revision: 2 }, request.text, 'replace', true).previousText, '乙案原文');
});
