import { createHash } from 'node:crypto';

/** RFC 4122 version/variant 位由 SHA-256 派生；仅用于稳定对象 ID，不承载秘密。 */
export function stableOperationUuid(namespace: string): string {
  const bytes = createHash('sha256').update(`lianyue-collab-object-v1\0${namespace}`, 'utf8').digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
