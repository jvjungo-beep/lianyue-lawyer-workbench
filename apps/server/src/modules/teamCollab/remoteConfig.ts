import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CollabMode, CollabSyncStatus } from '@litigation/shared';
import { COLLAB_OFFLINE_READ_LIMIT_MS } from '@litigation/shared';
import { isInsideNutstoreSyncRoot } from '../../nutstoreGuard.js';
import { ensureCollabLocalSchema, listRemotePendingOperations } from './localStore.js';

export interface RemoteCollabConfig {
  baseUrl: string;
  workspaceId: string;
  memberUuid: string;
  token: string;
  tokenExpiresAt?: string;
}

function privateRoot(): string {
  return path.resolve(process.env.TEAM_COLLAB_DATA_ROOT || path.join(os.homedir(), '.litigation-harness', 'team-collab'));
}

function configPath(): string {
  return path.join(privateRoot(), 'remote.json');
}

export function collabMode(): CollabMode {
  const value = process.env.COLLAB_MODE || 'local';
  if (value !== 'local' && value !== 'remote' && value !== 'importer') throw new Error('COLLAB_MODE 仅支持 local/remote/importer');
  return value;
}

function assertPrivateDirectory(root: string): void {
  if (isInsideNutstoreSyncRoot(root).inside) throw new Error('中央协作凭据不得存放在坚果云同步目录');
  let current = root;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const stat = fs.lstatSync(current);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('中央协作私有配置目录不能是符号链接');
}

export function readRemoteCollabConfig(): RemoteCollabConfig | null {
  const file = configPath();
  if (!fs.existsSync(file)) return null;
  assertPrivateDirectory(privateRoot());
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('中央协作配置必须是普通文件');
  if (process.platform !== 'win32' && (stat.mode & 0o077)) throw new Error('中央协作配置权限必须为 0600');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RemoteCollabConfig>;
  if (!parsed.baseUrl || !parsed.workspaceId || !parsed.memberUuid || !parsed.token) throw new Error('中央协作配置缺少必要字段');
  let url: URL;
  try { url = new URL(parsed.baseUrl); } catch { throw new Error('中央协作 URL 无效'); }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw new Error('中央协作仅允许 HTTPS（隔离回环测试可用 HTTP）');
  if (url.username || url.password || url.search || url.hash) throw new Error('中央协作 URL 不得包含凭据、查询或片段');
  if (parsed.token.length < 32 || /[\r\n]/.test(parsed.token)) throw new Error('中央协作 Token 格式无效');
  return {
    baseUrl: parsed.baseUrl.replace(/\/+$/, ''),
    workspaceId: parsed.workspaceId,
    memberUuid: parsed.memberUuid,
    token: parsed.token,
    ...(parsed.tokenExpiresAt ? { tokenExpiresAt: parsed.tokenExpiresAt } : {})
  };
}

/** 仅用于隔离测试或本机受控设置写入；返回值绝不包含 Token。 */
export function writeRemoteCollabConfig(config: RemoteCollabConfig): { workspaceId: string; memberUuid: string } {
  const root = privateRoot();
  assertPrivateDirectory(root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = configPath();
  const temp = path.join(root, `.remote-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
  readRemoteCollabConfig();
  return { workspaceId: config.workspaceId, memberUuid: config.memberUuid };
}

interface SyncStateRow {
  workspace_id: string;
  member_uuid: string;
  epoch: number;
  authz_version: number;
  cursor: string | null;
  watermark: number;
  last_synced_at: string | null;
  last_authorized_at: string | null;
  token_expires_at: string | null;
  degraded: number;
  message: string | null;
}

export function remoteInstanceKey(config: RemoteCollabConfig): string {
  return `${config.workspaceId}:${config.memberUuid}`;
}

export function getCollabSyncStatus(db: DatabaseSync, now = new Date()): CollabSyncStatus {
  ensureCollabLocalSchema(db);
  const mode = collabMode();
  const config = mode === 'remote' ? readRemoteCollabConfig() : null;
  if (mode !== 'remote') return { mode, configured: true, degraded: false, stale: false, pendingCount: 0, conflictCount: 0 };
  if (!config) return { mode, configured: false, degraded: true, stale: true, pendingCount: 0, conflictCount: 0, message: '尚未配置本机中央协作身份' };
  const state = db.prepare('SELECT * FROM remote_sync_state WHERE instance_key=?')
    .get(remoteInstanceKey(config)) as SyncStateRow | undefined;
  const pending = listRemotePendingOperations(db, config.memberUuid);
  const lastAuthorizedAt = state?.last_authorized_at || undefined;
  const tokenExpiresAt = config.tokenExpiresAt || state?.token_expires_at || undefined;
  const offlineDeadline = lastAuthorizedAt ? Date.parse(lastAuthorizedAt) + COLLAB_OFFLINE_READ_LIMIT_MS : 0;
  const tokenDeadline = tokenExpiresAt ? Date.parse(tokenExpiresAt) : Number.POSITIVE_INFINITY;
  const expired = now.getTime() > Math.min(offlineDeadline, tokenDeadline);
  return {
    mode,
    configured: true,
    workspaceId: config.workspaceId,
    memberUuid: config.memberUuid,
    ...(state ? {
      epoch: Number(state.epoch), authzVersion: Number(state.authz_version),
      ...(state.cursor ? { cursor: state.cursor } : {}), watermark: Number(state.watermark),
      ...(state.last_synced_at ? { lastSyncedAt: state.last_synced_at } : {}),
      ...(lastAuthorizedAt ? { lastAuthorizedAt } : {}), ...(tokenExpiresAt ? { tokenExpiresAt } : {})
    } : {}),
    degraded: expired || Boolean(state?.degraded),
    stale: expired || Boolean(state?.degraded),
    pendingCount: pending.filter(item => ['pending', 'sent', 'unknown'].includes(item.state)).length,
    conflictCount: pending.filter(item => item.state === 'conflict').length,
    ...(expired ? { message: '离线授权或 Token 已过期，旧缓存已隔离' } : state?.message ? { message: state.message } : {})
  };
}
