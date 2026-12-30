import test from 'node:test';
import assert from 'node:assert/strict';
import { beginRead, createReadState, failRead, succeedRead } from './readState';
import { isWorkbenchSessionRequiredError } from './workbenchSessionNotice';

test('读取失败保留同分区旧数据并标旧，403 立即遮蔽，迟到回包不覆盖新成功', () => {
  const initial = createReadState<string[]>('scope-a');
  const loading = beginRead(initial, 1);
  const ready = succeedRead(loading, 1, ['a'], '2026-12-29T00:00:00.000Z');
  const stale = failRead(beginRead(ready, 2), 2, new Error('503'));
  assert.equal(stale.phase, 'stale');
  assert.deepEqual(stale.data, ['a']);
  const late = failRead(stale, 1, new Error('late'));
  assert.equal(late.requestSeq, 2);
  const forbidden = failRead(beginRead(stale, 3), 3, Object.assign(new Error('no'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' }));
  assert.equal(forbidden.phase, 'forbidden');
  assert.equal(forbidden.data, undefined);
});

test('failRead 记录 errorStatus 与 errorCode，succeedRead 完整清空并区分子类型', () => {
  const initial = createReadState<string[]>('scope-a');
  const ready = succeedRead(beginRead(initial, 1), 1, ['ok'], '2026-12-30T00:00:00.000Z');

  const sessionExpired = failRead(beginRead(ready, 2), 2, Object.assign(new Error('会话失效'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' }));
  assert.equal(sessionExpired.errorStatus, 403);
  assert.equal(sessionExpired.errorCode, 'WORKBENCH_SESSION_REQUIRED');
  assert.equal(sessionExpired.lastSuccessAt, '2026-12-30T00:00:00.000Z', '403 遮蔽数据但保留历史成功时间供诊断');
  assert.equal(isWorkbenchSessionRequiredError(sessionExpired), true);

  const otherForbidden = failRead(beginRead(ready, 3), 3, Object.assign(new Error('业务禁止'), { status: 403, code: 'BUSINESS_FORBIDDEN' }));
  assert.equal(otherForbidden.phase, 'forbidden');
  assert.equal(otherForbidden.errorCode, 'BUSINESS_FORBIDDEN');
  assert.equal(isWorkbenchSessionRequiredError({ status: 403, code: 'BUSINESS_FORBIDDEN' }), false);
  assert.equal(isWorkbenchSessionRequiredError(Object.assign(new Error('x'), { status: 403, code: 'WORKBENCH_SESSION_REQUIRED' })), true);
  assert.equal(isWorkbenchSessionRequiredError(Object.assign(new Error('x'), { status: 503, code: 'WORKBENCH_SESSION_REQUIRED' })), false);

  const http503 = failRead(beginRead(ready, 4), 4, Object.assign(new Error('服务暂不可用'), { status: 503, code: 'UPSTREAM_503' }));
  assert.equal(http503.phase, 'stale');
  assert.equal(http503.errorStatus, 503);
  assert.equal(http503.errorCode, 'UPSTREAM_503');
  assert.equal(isWorkbenchSessionRequiredError(http503), false);

  const recovered = succeedRead(beginRead(http503, 5), 5, ['new'], '2026-12-30T01:00:00.000Z');
  assert.equal(recovered.phase, 'ready');
  assert.equal(recovered.error, undefined);
  assert.equal(recovered.errorStatus, undefined);
  assert.equal(recovered.errorCode, undefined);

  const nonErrorThrown = failRead(beginRead(recovered, 6), 6, '纯字符串错误');
  assert.equal(nonErrorThrown.errorStatus, undefined);
  assert.equal(nonErrorThrown.errorCode, undefined);
  assert.equal(nonErrorThrown.error, '纯字符串错误');
});
