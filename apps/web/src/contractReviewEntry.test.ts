import test from 'node:test';
import assert from 'node:assert/strict';
import { contractReviewFileError } from './contractReviewEntry';

test('合同审查快捷入口只接受 .docx 且沿用 30 MiB 上限', () => {
  assert.equal(contractReviewFileError({ name: '买卖合同.docx', size: 1024 }), '');
  assert.equal(contractReviewFileError({ name: '借款合同.DOCX', size: 1024 }), '');
  assert.match(contractReviewFileError({ name: '合同.pdf', size: 1024 }), /仅接受 \.docx/);
  assert.match(contractReviewFileError({ name: '合同.docx', size: 30 * 1024 * 1024 + 1 }), /30 MiB/);
  assert.equal(contractReviewFileError({ name: '合同.docx', size: 30 * 1024 * 1024 }), '');
  assert.match(contractReviewFileError(null), /请选择/);
});

