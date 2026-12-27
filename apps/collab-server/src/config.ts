export type CollabEnvironment = 'development' | 'test' | 'isolated' | 'production';
export type DurabilityMode = 'isolated' | 'postgres-sync';

export interface CollabConfig {
  env: CollabEnvironment;
  host: string;
  port: number;
  databaseUrl?: string;
  databaseSsl: boolean;
  databaseMax: number;
  cursorSecret: string;
  confirmationSecret: string;
  /** 受信身份签发方与断言验签密钥（V2 会话交换前置身份）。 */
  identityIssuer: string;
  identitySecret: string;
  /** 本服务实例的稳定标识，绑定在设备同步分区 K 中。 */
  serverInstanceId: string;
  /** V2 设备会话与断言默认有效期。 */
  deviceSessionTtlMs: number;
  bodyLimit: number;
  snapshotTtlMs: number;
  confirmationTtlMs: number;
  operationLeaseMs: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  durabilityMode?: DurabilityMode;
  durabilityStandbyName?: string;
  productionProtectionError?: string;
}

function integer(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`Expected a positive integer, got ${value}.`);
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CollabConfig {
  const requestedEnvironment = env.COLLAB_ENV ?? env.NODE_ENV ?? 'development';
  if (!['development', 'test', 'isolated', 'production'].includes(requestedEnvironment)) {
    throw new Error(`Unknown COLLAB_ENV/NODE_ENV: ${requestedEnvironment}.`);
  }
  const environment = requestedEnvironment as CollabEnvironment;
  const production = environment === 'production';
  const durabilityMode = env.COLLAB_DURABILITY_MODE as DurabilityMode | undefined;
  const cursorSecret = env.COLLAB_CURSOR_SECRET ?? 'isolated-development-only-cursor-secret-change-me';
  const confirmationSecret = env.COLLAB_CONFIRMATION_SECRET ?? 'isolated-development-only-confirmation-secret';
  const identitySecret = env.COLLAB_IDENTITY_SECRET ?? 'isolated-development-only-identity-secret';
  const identityIssuer = env.COLLAB_IDENTITY_ISSUER ?? 'isolated-test-idp';
  const serverInstanceId = env.COLLAB_SERVER_INSTANCE_ID ?? 'collab-isolated-dev';
  const protectionProblems: string[] = [];

  if (production && durabilityMode !== 'postgres-sync') {
    protectionProblems.push('COLLAB_DURABILITY_MODE=postgres-sync is required in production.');
  }
  if (production && !env.COLLAB_DURABILITY_STANDBY_NAME) {
    protectionProblems.push('COLLAB_DURABILITY_STANDBY_NAME is required in production.');
  }
  if (production && (!env.COLLAB_CURSOR_SECRET || env.COLLAB_CURSOR_SECRET.length < 32)) {
    protectionProblems.push('COLLAB_CURSOR_SECRET must contain at least 32 characters in production.');
  }
  if (production && (!env.COLLAB_CONFIRMATION_SECRET || env.COLLAB_CONFIRMATION_SECRET.length < 32)) {
    protectionProblems.push('COLLAB_CONFIRMATION_SECRET must contain at least 32 characters in production.');
  }
  if (!production && durabilityMode === 'postgres-sync' && !env.COLLAB_DURABILITY_STANDBY_NAME) {
    protectionProblems.push('COLLAB_DURABILITY_STANDBY_NAME is required for postgres-sync.');
  }
  if (production && (!env.COLLAB_IDENTITY_SECRET || env.COLLAB_IDENTITY_SECRET.length < 32)) {
    protectionProblems.push('COLLAB_IDENTITY_SECRET must contain at least 32 characters in production.');
  }
  if (production && !env.COLLAB_SERVER_INSTANCE_ID) {
    protectionProblems.push('COLLAB_SERVER_INSTANCE_ID is required in production.');
  }
  if (durabilityMode && !['isolated', 'postgres-sync'].includes(durabilityMode)) {
    protectionProblems.push('COLLAB_DURABILITY_MODE must be isolated or postgres-sync.');
  }

  return {
    env: environment,
    host: env.COLLAB_HOST ?? '127.0.0.1',
    port: integer(env.COLLAB_PORT, 8790),
    databaseUrl: env.COLLAB_DATABASE_URL ?? env.DATABASE_URL,
    databaseSsl: env.COLLAB_DATABASE_SSL === 'true',
    databaseMax: integer(env.COLLAB_DATABASE_POOL_MAX, 10),
    cursorSecret,
    confirmationSecret,
    identityIssuer,
    identitySecret,
    serverInstanceId,
    deviceSessionTtlMs: integer(env.COLLAB_DEVICE_SESSION_TTL_MS, 12 * 60 * 60_000),
    bodyLimit: 10 * 1024 * 1024,
    snapshotTtlMs: integer(env.COLLAB_SNAPSHOT_TTL_MS, 15 * 60_000),
    confirmationTtlMs: integer(env.COLLAB_CONFIRMATION_TTL_MS, 10 * 60_000),
    operationLeaseMs: integer(env.COLLAB_OPERATION_LEASE_MS, 30_000),
    rateLimitMax: integer(env.COLLAB_RATE_LIMIT_MAX, 600),
    rateLimitWindowMs: integer(env.COLLAB_RATE_LIMIT_WINDOW_MS, 60_000),
    durabilityMode: durabilityMode ?? (production ? undefined : 'isolated'),
    durabilityStandbyName: env.COLLAB_DURABILITY_STANDBY_NAME,
    productionProtectionError: protectionProblems.length > 0 ? protectionProblems.join(' ') : undefined
  };
}
