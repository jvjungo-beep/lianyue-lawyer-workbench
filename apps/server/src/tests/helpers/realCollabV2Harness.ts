import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { WORK_LOG_IDENTITY_AUDIENCE, canonicalizeCollabJson } from '@litigation/shared';
import { registerLocalApiGuard } from '../../localApiGuard.js';
import { registerTeamCollabRoutes } from '../../routes/teamCollab.js';
import { getDb } from '../../db.js';
import { resetWorkbenchSessionForTest } from '../../workbenchSession.js';

export const REAL_IDENTITY_SECRET = 'synthetic-v2-identity-secret-0123456789abcdef';
export const REAL_IDENTITY_ISSUER = 'synthetic-idp';

const harnessDir = path.dirname(fileURLToPath(import.meta.url));
function collabModuleUrl(relative: string): string {
  return pathToFileURL(path.resolve(harnessDir, '../../../../collab-server', relative)).href;
}

export interface RealSession {
  token: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  sessionId: string;
  epoch: number;
  authzVersion: number;
  displayName: string;
}

export interface RealV2Env {
  centralUrl: string;
  centralApp: any;
  centralPool: any;
  localApp: FastifyInstance;
  workbenchToken: string;
  workbenchCsrfToken: string;
  workbenchCookie: string;
  workbenchSetCookie: string;
  consumedBootstrapTicket: string;
  exchange(account: { subject: string; displayName: string }, deviceId: string): Promise<RealSession>;
  enablePersonalSync(workspaceId: string): Promise<void>;
  seedCase(workspaceId: string, portableCaseId: string, caseName?: string): Promise<void>;
  localInject(method: string, url: string, payload?: unknown, token?: string): Promise<{ statusCode: number; body: string; json: () => any }>;
  startLocalProfile(session: RealSession): Promise<{ profileId: string; workspaceId: string; memberUuid: string; deviceId: string }>;
  syncLocal(profileId: string): Promise<any>;
  seedRawLog(input: Record<string, unknown>): Promise<number>;
  stop(): Promise<void>;
}

export async function startRealV2Env(): Promise<RealV2Env> {
  const { startEmbeddedTestPostgres } = await import(collabModuleUrl('test/integration/embeddedPostgres.ts'))
    .then((mod: any) => mod) as any;
  const embedded = await startEmbeddedTestPostgres();
  const databaseUrl = embedded.databaseUrl as string;
  const schema = `collab_test_real_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  // 使用 collab-server 自带 pg 依赖创建隔离 schema pool（不修改 server 依赖清单）。
  const pgModule = await import(pathToFileURL(path.resolve(harnessDir, '../../../../collab-server/node_modules/pg/lib/index.js')).href);
  const PoolCtor = pgModule.default?.Pool ?? pgModule.Pool;
  const admin = new PoolCtor({ connectionString: databaseUrl, max: 2 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const options = `-c search_path=${schema}`;
  const centralPool = new PoolCtor({ connectionString: databaseUrl, options, max: 10, application_name: 'real-v2-central' });
  const collabDb = await import(collabModuleUrl('src/db.ts')) as any;
  await collabDb.runMigrations(centralPool);
  const { loadConfig } = await import(collabModuleUrl('src/config.ts')) as any;
  const { createApp: createCollabApp } = await import(collabModuleUrl('src/createApp.ts')) as any;
  const config = loadConfig({
    COLLAB_ENV: 'test',
    COLLAB_DATABASE_URL: databaseUrl,
    COLLAB_CURSOR_SECRET: 'synthetic-v2-cursor-secret-0123456789abcdef',
    COLLAB_CONFIRMATION_SECRET: 'synthetic-v2-confirmation-secret-0123456789abcdef',
    COLLAB_IDENTITY_SECRET: REAL_IDENTITY_SECRET,
    COLLAB_IDENTITY_ISSUER: REAL_IDENTITY_ISSUER,
    COLLAB_SERVER_INSTANCE_ID: 'real-central-instance',
    COLLAB_RATE_LIMIT_MAX: '100000'
  });
  const centralApp = await createCollabApp({ config, pool: centralPool });
  await centralApp.listen({ port: 0, host: '127.0.0.1' });
  const address = centralApp.server.address();
  if (!address || typeof address === 'string') throw new Error('central app did not bind a TCP port');
  const centralUrl = `http://127.0.0.1:${address.port}`;
  const { signLoginAssertion } = await import(collabModuleUrl('src/identityAssertion.ts')) as any;
  const { seedSyntheticLog } = await import(collabModuleUrl('test/integration/logBoundaryFixtures.ts')) as any;

  const localApp = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });
  registerLocalApiGuard(localApp);
  registerTeamCollabRoutes(localApp);
  await localApp.ready();
  getDb();

  // P1-B：模拟桌面启动器发放一次性启动票据，首开页面交换 HttpOnly 会话 Cookie + 页面级 CSRF 令牌。
  const consumedBootstrapTicket = resetWorkbenchSessionForTest();
  const sessionResponse = await localApp.inject({
    method: 'POST', url: '/api/workbench/session/bootstrap',
    headers: {
      host: '127.0.0.1:3090', origin: 'http://127.0.0.1:3090',
      'sec-fetch-site': 'same-origin', 'content-type': 'application/json'
    },
    payload: JSON.stringify({ ticket: consumedBootstrapTicket })
  });
  if (sessionResponse.statusCode !== 200) throw new Error(`workbench bootstrap failed: ${sessionResponse.body}`);
  const workbenchCsrfToken = JSON.parse(sessionResponse.body).csrfToken as string;
  const setCookieRaw = sessionResponse.headers['set-cookie'];
  const workbenchSetCookie = Array.isArray(setCookieRaw) ? String(setCookieRaw[0]) : String(setCookieRaw ?? '');
  const workbenchCookie = workbenchSetCookie.split(';')[0] ?? '';
  if (!workbenchCsrfToken || !workbenchCookie.includes('=')) throw new Error('workbench bootstrap response incomplete');
  const workbenchToken = workbenchCsrfToken;

  const localInject = async (method: string, url: string, payload?: unknown, csrfOverride = workbenchCsrfToken) => {
    const response = await localApp.inject({
      method: method as any, url,
      headers: {
        'content-type': 'application/json',
        'x-litigation-workbench': '1',
        'x-litigation-direct-user': '1',
        'x-litigation-csrf-token': csrfOverride,
        cookie: workbenchCookie
      },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) })
    });
    return {
      statusCode: response.statusCode,
      body: response.body,
      json: () => JSON.parse(response.body)
    };
  };

  return {
    centralUrl, centralApp, centralPool, localApp, workbenchToken, workbenchCsrfToken,
    workbenchCookie, workbenchSetCookie, consumedBootstrapTicket,
    async exchange(account, deviceId) {
      const now = Date.now();
      const payload = {
        issuer: REAL_IDENTITY_ISSUER,
        subject: account.subject,
        displayName: account.displayName,
        audience: WORK_LOG_IDENTITY_AUDIENCE,
        nonce: `nonce-${randomUUID()}-0123456789`,
        issuedAt: new Date(now - 1000).toISOString(),
        expiresAt: new Date(now + 5 * 60_000).toISOString(),
        space: { kind: 'personal', createPersonal: true },
        device: { deviceId, label: `real-${deviceId}` }
      };
      const response = await fetch(`${centralUrl}/v2/session/exchange`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, assertion: signLoginAssertion(REAL_IDENTITY_SECRET, payload) })
      });
      const body = await response.json() as any;
      if (!response.ok) throw new Error(`exchange failed ${response.status}: ${JSON.stringify(body)}`);
      return {
        token: body.token, workspaceId: body.workspaceId, memberUuid: body.memberUuid,
        deviceId: body.deviceId, sessionId: body.sessionId, epoch: body.epoch,
        authzVersion: body.authzVersion, displayName: body.displayName
      };
    },
    async enablePersonalSync(workspaceId) {
      await centralPool.query(`
        INSERT INTO workspace_feature_flags(workspace_id, flag, enabled, updated_by)
        VALUES ($1,'personalSync',true,'real-integration-test')
        ON CONFLICT (workspace_id, flag) DO UPDATE SET enabled = true, updated_at = now()
      `, [workspaceId]);
    },
    async seedCase(workspaceId, portableCaseId, caseName = '真实联调合成案') {
      await centralPool.query(`
        INSERT INTO case_bindings(workspace_id, portable_case_id, case_name, case_number)
        VALUES ($1,$2,$3,'REAL-SYN-001') ON CONFLICT (workspace_id, portable_case_id) DO NOTHING
      `, [workspaceId, portableCaseId, caseName]);
    },
    localInject,
    async startLocalProfile(session) {
      const bound = await localInject('POST', '/api/team-collab/v2/profiles/bind', {
        baseUrl: centralUrl, workspaceId: session.workspaceId, token: session.token, deviceId: session.deviceId
      });
      if (bound.statusCode !== 200) throw new Error(`local bind failed: ${bound.statusCode} ${bound.body}`);
      const body = bound.json();
      return {
        profileId: body.profile.profileId, workspaceId: body.profile.workspaceId,
        memberUuid: body.profile.memberUuid, deviceId: body.profile.deviceId
      };
    },
    async syncLocal(profileId) {
      const response = await localInject('POST', '/api/team-collab/v2/sync', { profileId });
      if (response.statusCode !== 200) throw new Error(`local sync failed: ${response.statusCode} ${response.body}`);
      return response.json();
    },
    async seedRawLog(input) {
      return seedSyntheticLog(centralPool, input);
    },
    async stop() {
      await localApp.close().catch(() => undefined);
      await centralApp.close().catch(() => undefined);
      await centralPool.end().catch(() => undefined);
      await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => undefined);
      await admin.end().catch(() => undefined);
      await embedded.stop().catch(() => undefined);
    }
  };
}

/** 中央会话令牌哈希签名辅助（仅真实联调测试使用，模拟本机代理持有会话令牌）。 */
export function sessionTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function memberSessionConfirmationProof(token: string, auth: {
  workspaceId: string; memberUuid: string; deviceId: string;
}, body: Record<string, any>): string {
  return createHmac('sha256', sessionTokenHash(token)).update(canonicalizeCollabJson({
    confirmationProofVersion: 2,
    protocolVersion: 2,
    workspaceId: auth.workspaceId,
    memberUuid: auth.memberUuid,
    deviceId: auth.deviceId,
    action: body.action,
    targetOperationId: body.targetOperationId,
    logId: body.logId,
    expectedRevision: body.expectedRevision,
    sourceRevision: body.sourceRevision ?? null,
    sourceDigest: body.sourceDigest ?? null,
    reason: body.reason,
    kind: body.approval.kind,
    acknowledgement: body.approval.acknowledgement,
    confirmedAt: body.approval.confirmedAt
  }), 'utf8').digest('hex');
}

export async function centralFetch<T = any>(
  env: RealV2Env, session: RealSession, method: string, urlPath: string,
  body?: unknown, operationId?: string
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${env.centralUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${session.token}`,
      'x-collab-protocol': '2',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(operationId ? { 'idempotency-key': operationId } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let parsed: any = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  return { status: response.status, body: parsed };
}
