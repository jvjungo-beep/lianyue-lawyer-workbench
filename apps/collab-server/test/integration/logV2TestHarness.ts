import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { WorkLogFeatureFlag } from '@litigation/shared';
import { WORK_LOG_IDENTITY_AUDIENCE } from '@litigation/shared';
import { createApp, type CollabApp } from '../../src/createApp.js';
import { loadConfig, type CollabConfig } from '../../src/config.js';
import { runMigrations, type DbPool } from '../../src/db.js';
import { signLoginAssertion, type LoginAssertionEnvelope } from '../../src/identityAssertion.js';
import { v2ConfirmationProof, type V2ConfirmationBody } from '../../src/routes/confirmations.js';
import { startEmbeddedTestPostgres } from './embeddedPostgres.js';
import { enableSyntheticFlags, type SyntheticAccount } from './logBoundaryFixtures.js';

export const TEST_IDENTITY_SECRET = 'synthetic-v2-identity-secret-0123456789abcdef';
export const TEST_IDENTITY_ISSUER = 'synthetic-idp';
export const TEST_CURSOR_SECRET = 'synthetic-v2-cursor-secret-0123456789abcdef';
export const TEST_CONFIRMATION_SECRET = 'synthetic-v2-confirmation-secret-0123456789abcdef';

export interface V2TestEnv {
  admin: pg.Pool;
  poolA: DbPool;
  poolB: DbPool;
  appA: CollabApp;
  appB: CollabApp;
  configA: CollabConfig;
  configB: CollabConfig;
  schema: string;
  stop(): Promise<void>;
}

export async function startV2TestEnv(options: {
  instanceA?: string;
  instanceB?: string;
  env?: 'test' | 'isolated' | 'production';
  extraConfigA?: Record<string, string>;
} = {}): Promise<V2TestEnv> {
  const embedded = process.env.COLLAB_TEST_DATABASE_URL ? undefined : await startEmbeddedTestPostgres();
  const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL || embedded?.databaseUrl;
  assert.ok(databaseUrl, 'COLLAB_TEST_DATABASE_URL is required; mocks are not accepted.');
  const url = new URL(databaseUrl);
  assert.match(url.pathname, /test/i, 'The integration database name must explicitly contain test.');
  const schema = `collab_test_v2_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const admin = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const optionsPg = `-c search_path=${schema}`;
  const poolA = new pg.Pool({ connectionString: databaseUrl, options: optionsPg, max: 10, application_name: 'collab-v2-test-a' });
  const poolB = new pg.Pool({ connectionString: databaseUrl, options: optionsPg, max: 10, application_name: 'collab-v2-test-b' });
  await runMigrations(poolA);
  const baseEnv: Record<string, string> = {
    COLLAB_ENV: options.env ?? 'test',
    COLLAB_DATABASE_URL: databaseUrl,
    COLLAB_CURSOR_SECRET: TEST_CURSOR_SECRET,
    COLLAB_CONFIRMATION_SECRET: TEST_CONFIRMATION_SECRET,
    COLLAB_IDENTITY_SECRET: TEST_IDENTITY_SECRET,
    COLLAB_IDENTITY_ISSUER: TEST_IDENTITY_ISSUER,
    COLLAB_RATE_LIMIT_MAX: '100000',
    ...(options.extraConfigA ?? {})
  };
  const configA = loadConfig({ ...baseEnv, COLLAB_SERVER_INSTANCE_ID: options.instanceA ?? 'collab-test-instance-a' });
  const configB = loadConfig({
    ...baseEnv,
    COLLAB_SERVER_INSTANCE_ID: options.instanceB ?? 'collab-test-instance-b',
    ...(options.env === 'production'
      ? {
        COLLAB_DURABILITY_MODE: 'isolated',
        COLLAB_CURSOR_SECRET: TEST_CURSOR_SECRET
      }
      : {})
  });
  const appA = await createApp({ config: configA, pool: poolA });
  const appB = await createApp({ config: configB, pool: poolB });
  return {
    admin, poolA, poolB, appA, appB, configA, configB, schema,
    async stop() {
      await appA.close().catch(() => undefined);
      await appB.close().catch(() => undefined);
      await poolA.end().catch(() => undefined);
      await poolB.end().catch(() => undefined);
      await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => undefined);
      await admin.end().catch(() => undefined);
      await embedded?.stop();
    }
  };
}

export function buildAssertion(
  secret: string,
  input: {
    account: SyntheticAccount;
    deviceId: string;
    space?: LoginAssertionEnvelope['space'];
    issuer?: string;
    nonce?: string;
    issuedAt?: Date;
    expiresAt?: Date;
    displayName?: string;
  }
): LoginAssertionEnvelope {
  const issuedAt = input.issuedAt ?? new Date(Date.now() - 1000);
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 5 * 60_000);
  const payload = {
    issuer: input.issuer ?? input.account.issuer,
    subject: input.account.subject,
    displayName: input.displayName ?? input.account.displayName,
    audience: WORK_LOG_IDENTITY_AUDIENCE,
    nonce: input.nonce ?? `nonce-${randomUUID()}-0123456789`,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    space: input.space ?? { kind: 'personal' as const, createPersonal: true },
    device: { deviceId: input.deviceId, label: '合成设备' }
  };
  return { ...payload, assertion: signLoginAssertion(secret, payload) };
}

export interface V2Session {
  token: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  sessionId: string;
  epoch: number;
  authzVersion: number;
  tokenExpiresAt: string;
  serverInstanceId: string;
}

export async function exchangeSession(
  app: FastifyInstance,
  secret: string,
  input: {
    account: SyntheticAccount;
    deviceId: string;
    space?: LoginAssertionEnvelope['space'];
    issuer?: string;
    nonce?: string;
    issuedAt?: Date;
    expiresAt?: Date;
    displayName?: string;
  }
): Promise<{ statusCode: number; body: any }> {
  const envelope = buildAssertion(secret, input);
  const response = await app.inject({
    method: 'POST', url: '/v2/session/exchange',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(envelope)
  });
  return { statusCode: response.statusCode, body: JSON.parse(response.body) };
}

export async function bindPersonalSession(
  env: V2TestEnv,
  app: FastifyInstance,
  input: {
    account: SyntheticAccount;
    deviceId: string;
    secret?: string;
    enablePersonalSync?: boolean;
  }
): Promise<V2Session> {
  const result = await exchangeSession(app, input.secret ?? TEST_IDENTITY_SECRET, {
    account: input.account, deviceId: input.deviceId,
    space: { kind: 'personal', createPersonal: true }
  });
  assert.ok(result.statusCode >= 200 && result.statusCode < 300, `${result.statusCode}: ${JSON.stringify(result.body)}`);
  if (input.enablePersonalSync !== false) {
    await enableSyntheticFlags(env.poolA, result.body.workspaceId, { personalSync: true });
  }
  return result.body as V2Session;
}

export function v2Headers(token: string, operationId?: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    ...(operationId ? { 'idempotency-key': operationId } : {})
  };
}

export async function v2Write(
  app: FastifyInstance,
  method: 'POST' | 'PATCH' | 'DELETE',
  url: string,
  token: string,
  body: Record<string, unknown>
) {
  const operationId = typeof body.operationId === 'string' ? body.operationId : undefined;
  return app.inject({
    method, url, headers: v2Headers(token, operationId), payload: JSON.stringify(body)
  });
}

export async function v2Read(app: FastifyInstance, url: string, token: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

export function parseJson<T = any>(response: { body: string }): T {
  return JSON.parse(response.body) as T;
}

export function assertOk(response: { statusCode: number; body: string }, label = ''): void {
  assert.ok(response.statusCode >= 200 && response.statusCode < 300, `${label} ${response.statusCode}: ${response.body}`);
}

export function confirmationBody(input: {
  operationId: string;
  targetOperationId: string;
  action: 'delete_log' | 'restore_log';
  logId: string;
  expectedRevision: number;
  epoch: number;
  authzVersion: number;
  reason: string;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
  confirmedAt?: Date;
}): V2ConfirmationBody {
  const confirmedAt = (input.confirmedAt ?? new Date()).toISOString();
  const base: Omit<V2ConfirmationBody, 'approval'> = {
    protocolVersion: 2,
    operationId: input.operationId,
    epoch: input.epoch,
    authzVersion: input.authzVersion,
    targetOperationId: input.targetOperationId,
    action: input.action,
    logId: input.logId,
    expectedRevision: input.expectedRevision,
    ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
    ...(input.sourceDigest !== undefined ? { sourceDigest: input.sourceDigest } : {}),
    reason: input.reason
  };
  const approval = {
    kind: 'user_double_check' as const,
    acknowledgement: 'CONFIRM' as const,
    confirmedAt,
    proof: ''
  };
  const proof = v2ConfirmationProof(TEST_CONFIRMATION_SECRET, {
    workspaceId: '',
    memberUuid: '',
    deviceId: ''
  } as any, { ...base, approval });
  // 调用方必须用真实 session 重新计算 proof；这里仅保持类型完整。
  void proof;
  return { ...base, approval };
}

export async function postConfirmation(
  app: FastifyInstance,
  session: V2Session,
  input: {
    operationId: string;
    targetOperationId: string;
    action: 'delete_log' | 'restore_log';
    logId: string;
    expectedRevision: number;
    reason: string;
    sourceRevision?: number | null;
    sourceDigest?: string | null;
    confirmedAt?: Date;
  }
): Promise<{ statusCode: number; body: any }> {
  const confirmedAt = (input.confirmedAt ?? new Date()).toISOString();
  const base = {
    protocolVersion: 2 as const,
    operationId: input.operationId,
    epoch: session.epoch,
    authzVersion: session.authzVersion,
    targetOperationId: input.targetOperationId,
    action: input.action,
    logId: input.logId,
    expectedRevision: input.expectedRevision,
    ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
    ...(input.sourceDigest !== undefined ? { sourceDigest: input.sourceDigest } : {}),
    reason: input.reason,
    approval: {
      kind: 'user_double_check' as const,
      acknowledgement: 'CONFIRM' as const,
      confirmedAt,
      proof: ''
    }
  };
  base.approval.proof = v2ConfirmationProof(TEST_CONFIRMATION_SECRET, {
    workspaceId: session.workspaceId, memberUuid: session.memberUuid, deviceId: session.deviceId
  }, base);
  const response = await v2Write(app, 'POST', `/v2/workspaces/${session.workspaceId}/confirmations`, session.token, base as any);
  return { statusCode: response.statusCode, body: parseJson(response) };
}

export async function createPersonalLog(
  app: FastifyInstance,
  session: V2Session,
  input: {
    portableCaseId: string;
    content: string;
    logDate?: string;
    logId?: string;
    operationId?: string;
    clientVisible?: boolean;
    sourceReference?: string | null;
  }
) {
  const operationId = input.operationId ?? `op-${randomUUID()}`;
  const logId = input.logId ?? `log-${randomUUID()}`;
  const response = await v2Write(app, 'POST', `/v2/workspaces/${session.workspaceId}/logs`, session.token, {
    protocolVersion: 2,
    operationId,
    epoch: session.epoch,
    authzVersion: session.authzVersion,
    logId,
    portableCaseId: input.portableCaseId,
    logDate: input.logDate ?? '2026-12-24',
    content: input.content,
    audience: 'personal',
    ...(input.clientVisible !== undefined ? { clientVisible: input.clientVisible } : {}),
    ...(input.sourceReference !== undefined ? { sourceReference: input.sourceReference } : {})
  });
  return { response, operationId, logId };
}

export const TEST_FLAGS: WorkLogFeatureFlag[] = ['personalSync', 'teamLogs', 'caseChannels', 'importEnabled'];
