import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balance, applySuggestion, blankLetter, compose, composeLocalLetter, letterSuggestionIssue, reviewIssues } from './drafting';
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
test('律师函按合并后的正文长度判断是否能接受修订，正好五万字仍可应用', () => {
  const suggestion = { base: '甲'.repeat(50000), from: 10, to: 11, text: '乙方' };
  assert.match(letterSuggestionIssue(suggestion), /50001.*50000.*超出 1 字/);
  assert.match(letterSuggestionIssue({ ...suggestion, text: '乙方代表' }), /50003.*超出 3 字/);
  assert.equal(suggestion.base.length, 50000);
  assert.equal(suggestion.text, '乙方');
  const exact = { ...suggestion, to: 12 };
  assert.equal(letterSuggestionIssue(exact), '');
  assert.equal(applySuggestion(exact.base, exact).length, 50000);
  assert.equal(letterSuggestionIssue({ ...suggestion, base: suggestion.base.slice(1) }), '');
});
test('本机起草按拼接后的完整字数检查，超限不改原稿和表单，缩短后恰好五万字可用', () => {
  const draft = {
    ...blankLetter(), sender: '甲', recipient: '乙', total: '100', paid: '0', firm: '合成律所',
    lawyer: '示例律师', lawyerId: 'a', date: '二〇二六年一月五日', facts: '事'.repeat(30000),
    body: '手写原稿', protectedLines: ['手写原稿'], confirmed: true,
  };
  draft.term = '期'.repeat(50001 - compose(draft).length);
  assert(draft.term.length < 30000);
  const before = structuredClone(draft);
  assert.throws(() => composeLocalLetter(draft), /50001.*50000.*超出 1 字.*保留原稿和表单/);
  assert.deepEqual(draft, before);
  assert.throws(() => composeLocalLetter({ ...draft, term: draft.term + '两字' }), /超出 3 字/);
  const exact = { ...draft, term: draft.term.slice(1) };
  assert.equal(composeLocalLetter(exact).length, 50000);
  assert.equal(composeLocalLetter(exact), compose(exact));
});
test('missing figures are visible before review', () => {
  assert.ok(reviewIssues('未经确认', '甲', '乙', '100.00', '五个工作日').length);
});
test('复核金额和期限按完整数字匹配，允许后文出现正确值及中文期限', () => {
  const check = (body: string, term = '5日') => reviewIssues('甲乙' + body, '甲', '乙', '100.00', term);
  assert.deepEqual(check('1100.00元，15日内'), ['金额', '期限']);
  assert.deepEqual(check('1,100.00元，5日内'), ['金额']);
  assert.deepEqual(check('100.001元，5日内'), ['金额']);
  assert.deepEqual(check('100.00元，1.5日内'), ['期限']);
  assert.deepEqual(check('100.00元，50日内', '5'), ['期限']);
  assert.deepEqual(check('1100.00元中100.00元应在5日内支付'), []);
  assert.deepEqual(check('100.00元，五个工作日内', '五个工作日'), []);
  assert.deepEqual(reviewIssues('甲100.00元，5日', '甲', '乙', '100.00', '5日'), ['收函人']);
});
test('千分位前后不误中带单位期限或金额，保留逗号分隔的完整值', () => {
  const check = (body: string, term: string) => reviewIssues('甲乙' + body, '甲', '乙', '100.00', term);
  assert.deepEqual(check('１，100.00元，1,100日内', '100日'), ['金额', '期限']);
  assert.deepEqual(check('100.00元，１,100个工作日', '100个工作日'), ['期限']);
  assert.deepEqual(check('100.00元，5，０００日', '5'), ['期限']);
  assert.deepEqual(check('100.00，100日内', '100日'), []);
  assert.deepEqual(check('100.00元，1,100日中另列100日', '100日'), []);
});
test('manual paragraph stays untouched on whole-letter suggestions', async () => {
  const { mergeLines, protectedAfterEdit } = await import('./drafting');
  assert.deepEqual(protectedAfterEdit('甲\n乙', '甲\n新乙', []), ['新乙']);
  assert.equal(mergeLines('甲\n新乙', '乙\n被改', ['新乙']), '乙\n新乙');
  assert.throws(() => mergeLines('甲\n乙', '甲', ['乙']));
});
test('多段和长段手改均完整保护，事实超限时精确提示', async () => {
  const { mergeLines, protectedAfterEdit, letterFactIssue } = await import('./drafting');
  const rows = Array.from({ length: 1001 }, (_, i) => '段落' + i);
  const body = rows.join('\n');
  assert.deepEqual(protectedAfterEdit('', body, []), rows);
  assert.deepEqual(protectedAfterEdit(body, body, rows), rows);
  assert.equal(mergeLines(body, rows.map(() => '改').join('\n'), rows), body);
  const long = '甲'.repeat(50000);
  assert.deepEqual(protectedAfterEdit('', long, []), [long]);
  assert.equal(letterFactIssue('甲'.repeat(30000)), '');
  assert.match(letterFactIssue('甲'.repeat(30001)), /事实与依据.*30001.*30000/);
});

test('formatted copies cannot silently lose draft warning', async () => {
  const { checkDraftMark } = await import('./drafting');
  assert.throws(() => checkDraftMark('<w:t>律师函</w:t>'));
  assert.doesNotThrow(() => checkDraftMark('<w:t>内部草稿</w:t><w:t>不得对外发送</w:t>'));
});
