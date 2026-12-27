import test from 'node:test';
import assert from 'node:assert/strict';
import type { CriminalReviewRunRecord } from '@litigation/shared';
import { pollingReviewId, reviewRequest } from './criminalReviewPolling';

test('M6-48 同一批续阅等待受理时不取旧终态，迟到的状态、取消和文档请求都失效', async () => {
  let current = true;
  const req = { isCurrent: () => current };
  const action = { current: 0 };
  const runId = 'same';
  const run = { runId, status: 'running' } as CriminalReviewRunRecord;
  const view = { status: 'running' as const, runId, run };
  assert.equal(pollingReviewId({ status: 'running' }), undefined);
  assert.equal(pollingReviewId({ ...view, run: { ...run, status: 'failed' } }), undefined);
  assert.equal(pollingReviewId(view), runId);
  const old = reviewRequest(req, action, false)!;
  const cancel = reviewRequest(req, action)!;
  const late = Promise.resolve().then(() => [old.isCurrent(), cancel.isCurrent()]);
  const resume = reviewRequest(req, action)!;
  const poll = reviewRequest(req, action, false)!;
  assert.deepEqual(await late, [false, false]);
  assert.ok(resume.isCurrent() && poll.isCurrent());
  current = false;
  assert.ok(!resume.isCurrent() && !poll.isCurrent());
  assert.equal(reviewRequest(null, action), null);
});
