import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewRequests } from './contractReviewState';

test('记录切换使全文与分节请求失效，切回原记录也不能接受旧结果', () => {
  const requests = createReviewRequests();
  requests.select('A');
  const history = requests.begin('history');
  const fullA = requests.begin('full', 'A');
  const partsA = requests.begin('parts', 'A');
  assert.ok(fullA() && partsA() && history());
  requests.select('B');
  const fullB = requests.begin('full', 'B');
  assert.ok(!fullA() && !partsA() && fullB() && history());
  requests.select('A');
  assert.ok(!fullA() && !partsA() && !fullB());
  assert.equal(requests.selectedId, 'A');
});

test('最新历史和当前节各自决定数据、错误及加载结束，刷新同一条记录保留当前请求', () => {
  const requests = createReviewRequests();
  const firstList = requests.begin('history');
  requests.select('B');
  const lastList = requests.begin('history');
  const manifest = requests.begin('parts', 'B');
  const firstPart = requests.begin('parts', 'B');
  const lastPart = requests.begin('parts', 'B');
  const full = requests.begin('full', 'B');
  assert.equal(requests.select('B'), false);
  assert.ok(!firstList() && !manifest() && !firstPart());
  assert.ok(lastList() && lastPart() && full());
});
