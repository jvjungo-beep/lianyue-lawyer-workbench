import { randomBytes, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { hashToken } from '../auth.js';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';

const { values } = parseArgs({
  options: {
    workspace: { type: 'string' },
    member: { type: 'string' },
    'expires-days': { type: 'string', default: '365' },
    rotate: { type: 'boolean', default: false }
  }
});
if (!values.workspace || !values.member) {
  throw new Error('Usage: member:token --workspace <workspaceId> --member <memberUuid> [--expires-days 365] [--rotate]');
}
const expiresDays = Number(values['expires-days']);
if (!Number.isSafeInteger(expiresDays) || expiresDays <= 0) throw new Error('expires-days must be a positive integer.');
const pool = createPool(loadConfig());
const client = await pool.connect();
try {
  await client.query('BEGIN');
  const member = await client.query(`
    SELECT 1 FROM members WHERE workspace_id = $1 AND member_uuid = $2 AND status = 'active' FOR UPDATE
  `, [values.workspace, values.member]);
  if (member.rowCount !== 1) throw new Error('Active member not found.');
  if (values.rotate) {
    await client.query(`
      UPDATE member_tokens SET revoked_at = now()
      WHERE workspace_id = $1 AND member_uuid = $2 AND revoked_at IS NULL
    `, [values.workspace, values.member]);
  }
  const token = `clb_${randomBytes(32).toString('base64url')}`;
  const tokenId = randomUUID();
  await client.query(`
    INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
    VALUES ($1,$2,$3,$4, now() + ($5::text || ' days')::interval)
  `, [values.workspace, tokenId, values.member, hashToken(token), String(expiresDays)]);
  await client.query('COMMIT');
  // Deliberately print the raw token exactly once. Only its SHA-256 hash is stored above.
  console.log(JSON.stringify({ tokenId, memberUuid: values.member, token }));
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
