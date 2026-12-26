import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { api } from './api';

test('归档提交携带操作号，补办按原操作号与步骤调用，并可列出待补办回执', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    });
    if (String(input).includes('/pending')) return Response.json({ operations: [] });
    if (String(input).includes('/retry')) return Response.json({ ok: true, operationId: 'op-1', stepId: 'appeal-1', state: 'committed', steps: [] });
    return Response.json({ results: [] });
  };
  try {
    await api.commitIntake([{
      intakeId: 'intake_1', caseId: 'case-1', targetFolderPath: '04_法院程序文件',
      confirmHearing: true, confirmPreservation: true, operationId: 'op-1'
    }]);
    await api.retryIntakeStep('op-1', 'appeal-1');
    await api.listPendingIntakeOperations();
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: '/api/intake/commit',
      method: 'POST',
      body: {
        assignments: [{
          intakeId: 'intake_1', caseId: 'case-1', targetFolderPath: '04_法院程序文件',
          confirmHearing: true, confirmPreservation: true, operationId: 'op-1'
        }]
      }
    },
    { url: '/api/intake/operations/op-1/steps/appeal-1/retry', method: 'POST', body: undefined },
    { url: '/api/intake/operations/pending', method: 'GET', body: undefined }
  ]);
});

test('收件确认与结果逐项展示文件、每项提醒状态与补办入口，缺送达日不代填', () => {
  const source = fs.readFileSync(new URL('./components/GlobalIntakeModal.tsx', import.meta.url), 'utf8');
  for (const label of ['已登记', '已存在', '未选择', '不适用', '待核实', '未登记', '复用原件', '未写入']) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /上诉提醒/);
  assert.match(source, /日期待核实/);
  assert.match(source, /送达日待核实：未用落款日代填实际送达日/);
  assert.match(source, /未勾选的提醒不会登记/);
  assert.match(source, /文件写入失败不会建立任何关联提醒/);
  assert.match(source, /只补这一步/);
  assert.match(source, /补办这一步/);
  assert.match(source, /需补办 \/ 待核实的归档/);
  assert.match(source, /api\.retryIntakeStep\(/);
  assert.match(source, /frozenCommitOperationId\(it,/);
  assert.match(source, /commitOperationsRef/);
  assert.match(source, /请在原提醒中核对实际日期/);
});
