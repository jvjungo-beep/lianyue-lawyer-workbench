import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balance, applySuggestion, reviewIssues } from './drafting';
test('exact cents and no invalid amounts', () => {
  assert.equal(balance('30000', '10000'), '20000.00');
  assert.equal(balance('0.30', '0.10'), '0.20');
  for (const n of ['-1', '2.345', 'NaN', '', '999999999999999999999']) assert.equal(balance('2', n), null);
});
test('only patch original selection and reject stale suggestion', () => {
  const change = { base: 'a b c', from: 2, to: 3, text: 'B' };
  assert.equal(applySuggestion('a b c', change), 'a B c');
  assert.throws(() => applySuggestion('d b c', change));
});
test('missing figures are visible before review', () => {
  assert.ok(reviewIssues('未经确认', '甲', '乙', '100.00', '五个工作日').length);
});
test('manual paragraph stays untouched on whole-letter suggestions', async () => {
  const { mergeLines, protectedAfterEdit } = await import('./drafting');
  assert.deepEqual(protectedAfterEdit('甲\n乙', '甲\n新乙', []), ['新乙']);
  assert.equal(mergeLines('甲\n新乙', '乙\n被改', ['新乙']), '乙\n新乙');
  assert.throws(() => mergeLines('甲\n乙', '甲', ['乙']));
});
test('formatted copies cannot silently lose draft warning', async () => {
  const { checkDraftMark } = await import('./drafting');
  assert.throws(() => checkDraftMark('<w:t>律师函</w:t>'));
  assert.doesNotThrow(() => checkDraftMark('<w:t>内部草稿</w:t><w:t>不得对外发送</w:t>'));
});
