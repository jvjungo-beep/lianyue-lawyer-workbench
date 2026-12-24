import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  canonicalizeCollabJson,
  digestCollabContent,
  fingerprintCollabRequest,
  assertCollabTextLength,
  sha256CollabText
} from '@litigation/shared';

test('协作规范化区分字段缺失与显式 null，且对象键顺序稳定', () => {
  assert.equal(canonicalizeCollabJson({ b: 2, a: undefined }), '{"b":2}');
  assert.equal(canonicalizeCollabJson({ b: 2, a: null }), '{"a":null,"b":2}');
  assert.equal(canonicalizeCollabJson({ z: '正文', a: { b: 1, a: true } }), '{"a":{"a":true,"b":1},"z":"正文"}');
  assert.throws(() => canonicalizeCollabJson([undefined]), /undefined/);
});

test('协作 SHA-256 与 Node 标准实现一致，覆盖中文、emoji 和 CRLF', () => {
  for (const value of ['', 'abc', '工作日志\r\n  原始空白  ', '😀'.repeat(1000)]) {
    assert.equal(sha256CollabText(value), createHash('sha256').update(value, 'utf8').digest('hex'));
  }
  assert.notEqual(digestCollabContent({ content: '甲\r\n乙' }), digestCollabContent({ content: '甲\n乙' }));
});

test('协作请求指纹包含主体、代次、路径和原始正文', () => {
  const base = {
    actorMemberUuid: 'member-a', workspaceId: 'lianyue-pilot', epoch: 3,
    method: 'post', path: '/v1/workspaces/lianyue-pilot/logs', operationId: 'op-1',
    body: { date: '2026-12-24', content: '  原文\r\n', expectedRevision: null }
  };
  const fingerprint = fingerprintCollabRequest(base);
  assert.equal(fingerprint, fingerprintCollabRequest({ ...base, method: 'POST', body: { content: '  原文\r\n', expectedRevision: null, date: '2026-12-24' } }));
  assert.notEqual(fingerprint, fingerprintCollabRequest({ ...base, body: { ...base.body, content: '原文\n' } }));
  assert.notEqual(fingerprint, fingerprintCollabRequest({ ...base, epoch: 4 }));
});

test('协作正文只以去空白结果判空，不修改原文且按 Unicode 码点计数', () => {
  const original = '  甲\r\n乙  ';
  assertCollabTextLength(original, 20, '正文');
  assert.equal(original, '  甲\r\n乙  ');
  assertCollabTextLength('😀😀', 2, '正文');
  assert.throws(() => assertCollabTextLength('😀😀', 1, '正文'), /Unicode/);
  assert.throws(() => assertCollabTextLength(' \r\n ', 20, '正文'), /不能为空/);
  assert.throws(() => assertCollabTextLength('\ud800', 20, '正文'), /代理项/);
});
