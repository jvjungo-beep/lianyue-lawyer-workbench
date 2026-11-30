import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkAuthor } from './workAuthor';

test('本机工作署名只接受有效的律师 ID 和姓名', () => {
  assert.deepEqual(parseWorkAuthor('{"id":"lawyer-a","name":"张律师"}'), { id: 'lawyer-a', name: '张律师' });
  assert.equal(parseWorkAuthor('{"id":"","name":"张律师"}'), null);
  assert.equal(parseWorkAuthor('{"id":"lawyer-a"}'), null);
  assert.equal(parseWorkAuthor('not-json'), null);
  assert.equal(parseWorkAuthor(null), null);
});
