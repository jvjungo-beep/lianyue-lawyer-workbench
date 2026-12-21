import test from 'node:test';
import assert from 'node:assert/strict';
import * as shared from '@litigation/shared';

function helpers() {
  const api = shared as unknown as {
    inferDraftingTemplateDocType?: (name: string) => string;
    isDraftingTemplateDocType?: (value: unknown) => boolean;
  };
  assert.equal(typeof api.inferDraftingTemplateDocType, 'function');
  assert.equal(typeof api.isDraftingTemplateDocType, 'function');
  return api as {
    inferDraftingTemplateDocType: (name: string) => string;
    isDraftingTemplateDocType: (value: unknown) => boolean;
  };
}

test('draftingTemplate 仅识别官方保全与撤诉模板及常见副本后缀', () => {
  const { inferDraftingTemplateDocType: infer } = helpers();
  assert.equal(infer('申请书（申请诉讼财产保全用）.docx'), 'preserve');
  assert.equal(infer('申请书（申请诉讼财产保全用） - 副本 (1).docx'), 'preserve');
  assert.equal(infer('申请书（申请撤回起诉用）（副本）.docx'), 'withdraw');
  assert.equal(infer('申请书(申请撤回起诉用).DOCX'), 'withdraw');
  for (const name of [
    '申请书（申请撤回反诉用）.docx',
    '申请书（诉前或者仲裁前申请财产保全用）.docx',
    '财产保全申请书.docx',
    '申请书（申请诉讼财产保全用）-最终版.docx',
  ])
    assert.equal(infer(name), 'other', name);
});

test('draftingTemplate 类型守卫只接受严格枚举', () => {
  const { isDraftingTemplateDocType: guard } = helpers();
  assert.deepEqual(['preserve', 'withdraw', 'other', 'Preserve', '', undefined, null, 1].map(guard), [
    true,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
});
