import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, logVersionDigest, sha256Text } from '../../src/fingerprint.js';
import { signToken, verifyToken } from '../../src/cursor.js';
import { loadConfig } from '../../src/config.js';
import { parseWith, preservedText } from '../../src/validation.js';
import { AppError } from '../../src/errors.js';
import { confirmationProof } from '../../src/routes/confirmations.js';

test('canonical fingerprint preserves missing vs null and object key order is stable', () => {
  const left = { b: null, a: 'x' };
  const right = { a: 'x' };
  assert.notEqual(sha256Text(canonicalJson(left)), sha256Text(canonicalJson(right)));
  assert.equal(canonicalJson(left), canonicalJson({ a: 'x', b: null }));
  assert.equal(canonicalJson({ z: [null, { b: 2, a: 1 }] }), '{"z":[null,{"a":1,"b":2}]}');
});

test('raw text digest does not trim, normalize Unicode, or convert CRLF', () => {
  const original = '  第一行\r\n第二行 e\u0301  \r\n';
  assert.equal(logVersionDigest('2026-12-24', original), logVersionDigest('2026-12-24', original));
  assert.notEqual(logVersionDigest('2026-12-24', original), logVersionDigest('2026-12-24', original.trim()));
  assert.notEqual(logVersionDigest('2026-12-24', original), logVersionDigest('2026-12-24', original.replaceAll('\r\n', '\n')));
  assert.notEqual(logVersionDigest('2026-12-24', original), logVersionDigest('2026-12-24', original.normalize('NFC')));
});

test('text limits return 413 while valid raw text is returned byte-for-byte as a JS string', () => {
  const raw = '  e\u0301\r\n  ';
  assert.equal(parseWith(preservedText(20_000), raw), raw);
  assert.throws(() => parseWith(preservedText(2), '一二三'), (error) => {
    return error instanceof AppError && error.statusCode === 413 && error.code === 'BODY_TOO_LARGE';
  });
  assert.throws(() => parseWith(preservedText(20), 'a\u0000b'), (error) => {
    return error instanceof AppError && error.statusCode === 400;
  });
});

test('Date values have deterministic canonical representation for snapshot manifests', () => {
  assert.equal(canonicalJson({ at: new Date('2026-12-24T01:02:03.000Z') }), '{"at":"2026-12-24T01:02:03.000Z"}');
});

test('opaque cursor authenticates its payload and rejects tampering or wrong kind', () => {
  const secret = 'synthetic-unit-test-secret-that-is-long-enough';
  const token = signToken(secret, { kind: 'event_cursor', afterSeq: 42 });
  const decoded = verifyToken<{ kind: 'event_cursor'; afterSeq: number }>(secret, token, 'event_cursor');
  assert.equal(decoded.afterSeq, 42);
  assert.throws(() => verifyToken(secret, `${token.slice(0, -1)}x`, 'event_cursor'), /invalid or expired/);
  assert.throws(() => verifyToken(secret, token, 'snapshot_page'), /invalid or expired/);
});

test('double-check credential binds the exact target, operation, reason and member', () => {
  const body: any = {
    operationId: 'confirm-request', epoch: 1, authzVersion: 1,
    targetOperationId: 'delete-operation', action: 'delete_log', logId: 'log-1',
    expectedRevision: 3, reason: 'raw\r\nreason',
    approval: { kind: 'user_double_check', acknowledgement: 'CONFIRM', confirmedAt: '2026-12-24T00:00:00.000Z', proof: '0'.repeat(64) }
  };
  const auth = { workspaceId: 'lianyue-pilot', memberUuid: crypto.randomUUID() };
  const secret = 'synthetic-confirmation-secret-for-unit-test';
  const proof = confirmationProof(secret, auth, body);
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.notEqual(confirmationProof(secret, auth, { ...body, reason: 'changed' }), proof);
  assert.notEqual(confirmationProof(secret, { ...auth, memberUuid: crypto.randomUUID() }, body), proof);
  assert.notEqual(confirmationProof(secret, auth, { ...body, expectedRevision: 4 }), proof);
});

test('production is not ready without protected synchronous durability configuration', () => {
  const config = loadConfig({ COLLAB_ENV: 'production', COLLAB_DATABASE_URL: 'postgresql://unused/test' });
  assert.match(config.productionProtectionError ?? '', /postgres-sync/);
  const isolated = loadConfig({ COLLAB_ENV: 'test' });
  assert.equal(isolated.durabilityMode, 'isolated');
  assert.equal(isolated.productionProtectionError, undefined);
});
