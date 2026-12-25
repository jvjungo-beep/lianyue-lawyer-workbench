import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('合同审查上传提示如实说明正文发往配置模型通道，不残留“仅本地处理”', () => {
  const source = readFileSync(fileURLToPath(new URL('./components/ContractReviewView.tsx', import.meta.url)), 'utf8');
  assert.doesNotMatch(source, /仅本地处理/);
  assert.match(source, /正文会发往当前配置的文本模型通道/);
  assert.match(source, /受隐私模式约束/);
});
