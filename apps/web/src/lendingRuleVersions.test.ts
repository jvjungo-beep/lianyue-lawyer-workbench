import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lendingRuleDefaults } from '@litigation/shared';
import { checkRuleMark } from '@litigation/shared';
import { recordRuleVersion } from './lendingRuleVersions';
import { checkDraftMark } from './drafting';

test('虚拟试填同一输入两次生成与人工另存分开，父版和输入快照保持不变', async () => {
  const input = { ...lendingRuleDefaults };
  const v1 = recordRuleVersion([], { file: new File(['a'], 'a.docx'), input });
  const v2 = recordRuleVersion(v1, { file: new File(['a'], 'b.docx'), input });
  assert.equal(recordRuleVersion(v2, { file: v2[0].file, input }), v2);
  input.secured = false;
  const v3 = recordRuleVersion(v2, { parent: 1, file: new File(['改稿'], 'c.docx') });
  assert.deepEqual(v3.map(v => [v.id, v.parent]), [[3, 1], [2, undefined], [1, undefined]]);
  assert.equal(v3[0].input, v1[0].input);
  assert.equal(v3[0].input.secured, true);
  assert.equal(await v3[2].file.text(), 'a');
  assert.equal(await v3[0].file.text(), '改稿');
  assert.throws(() => recordRuleVersion(v3, { parent: 8, file: v3[0].file }), /来源/);
  assert.throws(() => recordRuleVersion(v3, { file: new File([], '空.docx'), input }), /为空/);
  assert.equal(v3.length, 3);
});

test('人工副本保留标题和虚拟标记，内部草稿和试填标记不可互换', () => {
  const source = '<w:p><w:t>民事起诉状</w:t></w:p><w:p><w:t>（民间借贷纠纷）</w:t></w:p>' +
    '<w:p><w:t>虚拟测试，</w:t><w:t>禁止提交</w:t></w:p><w:tbl/>';
  checkRuleMark(source);
  assert.throws(() => checkRuleMark(source.replace('禁止提交', '')), /标记/);
  for (const replacement of ['<w:vanish/>', '<w:webHidden/>', '<w:del/>', '<w:moveFrom/>']) {
    assert.throws(() => checkRuleMark(source.replace('<w:t>禁止', replacement + '<w:t>禁止')), /标记/);
  }
  assert.throws(() => checkRuleMark(source.replace('禁止提交', '禁止提交已撤销')), /标记/);
  assert.throws(() => checkRuleMark(source.replace(/w:t\b/g, 'w:delText')), /标记/);
  assert.throws(() => checkRuleMark('内部草稿 不得对外发送'), /标记/);
  assert.throws(() => checkDraftMark(source), /内部草稿/);
});
