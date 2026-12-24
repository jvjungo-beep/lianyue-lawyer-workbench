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

export interface RemoteCollabConfigPublic {
  configured: boolean;
  mode: CollabMode;
  baseUrl?: string;
  workspaceId?: string;
  memberUuid?: string;
  tokenExpiresAt?: string;
  hasToken: boolean;
}

function privateRoot(): string {
  return path.resolve(process.env.TEAM_COLLAB_DATA_ROOT || path.join(os.homedir(), '.litigation-harness', 'team-collab'));
}

export function collabMode(): CollabMode {
  const value = process.env.COLLAB_MODE || 'local';
  if (value !== 'local' && value !== 'remote' && value !== 'importer') throw new Error('COLLAB_MODE 仅支持 local/remote/importer');
  return value;
}

function pathWithin(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** macOS 的 /var、/tmp 是系统级别名；只规范化这个受信前缀，私有路径内部的链接仍逐级拒绝。 */
function pathForComponentChecks(root: string): string {
  const absolute = path.resolve(root);
  for (const base of [os.tmpdir(), os.homedir()]) {
    const trusted = path.resolve(base);
    if (!pathWithin(trusted, absolute)) continue;
    try {
      return path.resolve(fs.realpathSync.native(trusted), path.relative(trusted, absolute));
    } catch {
      return absolute;
    }
  }
  return absolute;
}

function assertNoSymbolicLinkComponents(root: string): void {
  const target = pathForComponentChecks(root);
  const parsed = path.parse(target);
  let current = parsed.root;
  for (const segment of target.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('中央协作私有配置路径逐级都必须是真实目录，不能包含符号链接');
  }
}

/** 返回已解析的真实根；根尚不存在时返回 null，但仍检查既有父链和同步位置。 */
function assertPrivateDirectory(root: string, checkPermissions = true): string | null {
  if (isInsideNutstoreSyncRoot(root).inside) throw new Error('中央协作凭据不得存放在坚果云同步目录');
  assertNoSymbolicLinkComponents(root);
  const checkedRoot = pathForComponentChecks(root);
  let existing = checkedRoot;
  let stat = fs.lstatSync(existing, { throwIfNoEntry: false });
  while (!stat) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('中央协作私有配置目录没有可用的真实父目录');
    existing = parent;
    stat = fs.lstatSync(existing, { throwIfNoEntry: false });
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('中央协作私有配置父目录无效');
  const realExisting = fs.realpathSync.native(existing);
  const realRoot = path.resolve(realExisting, path.relative(existing, checkedRoot));
  // mkdir 后或既有目录读取时，必须按 realpath 再判定，防止父链落入同步目录。
  if (isInsideNutstoreSyncRoot(realRoot).inside) throw new Error('中央协作凭据真实目录不得位于坚果云同步位置');
  const rootStat = fs.lstatSync(checkedRoot, { throwIfNoEntry: false });
  if (!rootStat) return null;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('中央协作私有配置目录必须是真实目录');
  if (checkPermissions && process.platform !== 'win32' && (rootStat.mode & 0o077)) {
    throw new Error('中央协作私有配置父目录权限不得向其他用户开放');
  }
  return realRoot;
}

function openConfigNoFollow(file: string): number {
  return fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
}

export function readRemoteCollabConfig(): RemoteCollabConfig | null {
  const root = privateRoot();
  const realRoot = assertPrivateDirectory(root);
  if (!realRoot) return null;
  const file = path.join(realRoot, 'remote.json');
  const pathStat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!pathStat) return null;
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) throw new Error('中央协作配置必须是非符号链接普通文件');
  let fd: number;
  try {
    fd = openConfigNoFollow(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: Partial<RemoteCollabConfig>;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('中央协作配置必须是非符号链接普通文件');
    if (process.platform !== 'win32' && (stat.mode & 0o077)) throw new Error('中央协作配置权限必须为 0600');
    // 打开后再复核父目录，最终文件权限则使用同一 fd 的 fstat，避免路径替换竞争。
    assertPrivateDirectory(root);
    parsed = JSON.parse(fs.readFileSync(fd, 'utf8')) as Partial<RemoteCollabConfig>;
  } finally {
    fs.closeSync(fd);
  }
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
  assertPrivateDirectory(root, false);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(root, 0o700);
  const realRoot = assertPrivateDirectory(root)!;
  const file = path.join(realRoot, 'remote.json');
  const temp = path.join(realRoot, `.remote-${process.pid}-${Date.now()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(fd, JSON.stringify(config, null, 2), 'utf8');
    fs.fsyncSync(fd);
    const tempStat = fs.fstatSync(fd);
    if (!tempStat.isFile() || (process.platform !== 'win32' && (tempStat.mode & 0o077))) throw new Error('中央协作临时配置权限必须为 0600');
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
    const finalStat = fs.lstatSync(file);
    if (finalStat.isSymbolicLink() || !finalStat.isFile()) throw new Error('中央协作最终配置必须是非符号链接普通文件');
    if (process.platform !== 'win32' && (finalStat.mode & 0o077)) throw new Error('中央协作最终配置权限必须为 0600');
    assertPrivateDirectory(root);
    readRemoteCollabConfig();
    return { workspaceId: config.workspaceId, memberUuid: config.memberUuid };
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch { /* 临时文件不存在或已发布，无需清理 */ }
    throw error;
  }
}

export function deleteRemoteCollabConfig(): boolean {
  const root = privateRoot();
  const realRoot = assertPrivateDirectory(root, false);
  if (!realRoot) return false;
  const file = path.join(realRoot, 'remote.json');
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}

export function getPublicRemoteCollabConfig(): RemoteCollabConfigPublic {
  const mode = collabMode();
  try {
    const config = readRemoteCollabConfig();
    if (!config) return { configured: false, mode, hasToken: false };
    return {
      configured: true,
      mode,
      baseUrl: config.baseUrl,
      workspaceId: config.workspaceId,
      memberUuid: config.memberUuid,
      ...(config.tokenExpiresAt ? { tokenExpiresAt: config.tokenExpiresAt } : {}),
      hasToken: true
    };
  } catch {
    return { configured: false, mode, hasToken: false };
  }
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
