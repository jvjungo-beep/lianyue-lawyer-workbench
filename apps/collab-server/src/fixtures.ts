import { randomBytes, randomUUID } from 'node:crypto';
import type { DbClient, DbPool } from './db.js';
import { hashToken, type MemberRole } from './auth.js';
import type { GrantAction, ResourceScope } from './permissions.js';

export interface FixtureMember {
  memberUuid: string;
  displayName: string;
  role: MemberRole;
  token: string;
}

export interface SyntheticFixture {
  workspaceId: string;
  members: FixtureMember[];
  caseIds: string[];
}

export async function insertWorkspace(
  client: DbPool | DbClient,
  workspaceId: string,
  name = `Synthetic ${workspaceId}`
): Promise<void> {
  await client.query('INSERT INTO workspaces(workspace_id, name) VALUES ($1,$2)', [workspaceId, name]);
  await client.query('INSERT INTO workspace_heads(workspace_id) VALUES ($1)', [workspaceId]);
}

export async function insertMember(
  client: DbPool | DbClient,
  workspaceId: string,
  displayName: string,
  role: MemberRole,
  memberUuid = randomUUID()
): Promise<{ memberUuid: string; token: string; tokenId: string }> {
  await client.query(`
    INSERT INTO members(workspace_id, member_uuid, display_name, role) VALUES ($1,$2,$3,$4)
  `, [workspaceId, memberUuid, displayName, role]);
  const token = `clb_${randomBytes(32).toString('base64url')}`;
  const tokenId = randomUUID();
  await client.query(`
    INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
    VALUES ($1,$2,$3,$4, now() + interval '365 days')
  `, [workspaceId, tokenId, memberUuid, hashToken(token)]);
  return { memberUuid, token, tokenId };
}

export async function insertCase(
  client: DbPool | DbClient,
  workspaceId: string,
  portableCaseId: string,
  caseName: string,
  caseNumber: string | null = null
): Promise<void> {
  await client.query(`
    INSERT INTO case_bindings(workspace_id, portable_case_id, case_name, case_number)
    VALUES ($1,$2,$3,$4)
  `, [workspaceId, portableCaseId, caseName, caseNumber]);
}

export async function insertGrant(
  client: DbPool | DbClient,
  input: {
    workspaceId: string;
    memberUuid: string;
    scopeType: ResourceScope;
    scopeId: string;
    portableCaseId?: string | null;
    action: GrantAction;
    grantedBy?: string | null;
  }
): Promise<string> {
  const grantId = randomUUID();
  await client.query(`
    INSERT INTO resource_grants(
      workspace_id, grant_id, member_uuid, scope_type, scope_id,
      portable_case_id, action, granted_by
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
  `, [
    input.workspaceId, grantId, input.memberUuid, input.scopeType, input.scopeId,
    input.portableCaseId ?? (input.scopeType === 'case' ? input.scopeId : null),
    input.action, input.grantedBy ?? input.memberUuid
  ]);
  await client.query(`
    INSERT INTO resource_grant_events(workspace_id, event_id, grant_id, action, actor_member_uuid, payload)
    VALUES ($1,$2,$3,'granted',$4,$5::jsonb)
  `, [input.workspaceId, randomUUID(), grantId, input.grantedBy ?? input.memberUuid, JSON.stringify({
    scopeType: input.scopeType, scopeId: input.scopeId, action: input.action, synthetic: true
  })]);
  return grantId;
}

/** Synthetic-only fixture. It refuses production and non-test-looking workspaces by default. */
export async function createSyntheticFixture(pool: DbPool, workspaceId: string): Promise<SyntheticFixture> {
  if (process.env.COLLAB_ENV === 'production') throw new Error('Synthetic fixtures are forbidden in production.');
  if (!/(test|pilot|isolated)/i.test(workspaceId) && process.env.COLLAB_ALLOW_FIXTURE !== '1') {
    throw new Error('Fixture workspace must contain test, pilot, or isolated; set COLLAB_ALLOW_FIXTURE=1 to override explicitly.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await insertWorkspace(client, workspaceId);
    const a = await insertMember(client, workspaceId, 'Synthetic Lawyer A', 'lawyer');
    const b = await insertMember(client, workspaceId, 'Synthetic Assistant B', 'assistant');
    const admin = await insertMember(client, workspaceId, 'Synthetic Admin', 'admin');
    const caseA = `synthetic-case-a-${randomUUID()}`;
    const caseB = `synthetic-case-b-${randomUUID()}`;
    await insertCase(client, workspaceId, caseA, 'Synthetic Case A', 'SYN-A-001');
    await insertCase(client, workspaceId, caseB, 'Synthetic Case B', 'SYN-B-001');
    for (const member of [a, b]) {
      for (const action of ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted', 'client_export', 'log_backup', 'assign'] as GrantAction[]) {
        await insertGrant(client, {
          workspaceId, memberUuid: member.memberUuid, scopeType: 'case', scopeId: caseA,
          action, grantedBy: admin.memberUuid
        });
      }
    }
    for (const action of ['read', 'append', 'edit', 'delete', 'restore', 'history', 'view_deleted', 'log_backup'] as GrantAction[]) {
      await insertGrant(client, {
        workspaceId, memberUuid: a.memberUuid, scopeType: 'case', scopeId: caseB,
        action, grantedBy: admin.memberUuid
      });
    }
    await client.query('COMMIT');
    return {
      workspaceId,
      members: [
        { memberUuid: a.memberUuid, displayName: 'Synthetic Lawyer A', role: 'lawyer', token: a.token },
        { memberUuid: b.memberUuid, displayName: 'Synthetic Assistant B', role: 'assistant', token: b.token },
        { memberUuid: admin.memberUuid, displayName: 'Synthetic Admin', role: 'admin', token: admin.token }
      ],
      caseIds: [caseA, caseB]
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
