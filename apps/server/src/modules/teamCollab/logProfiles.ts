import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkLogFeatureFlags, WorkLogProfileInfo } from '@litigation/shared';
import { isInsideNutstoreSyncRoot } from '../../nutstoreGuard.js';
import {
  WorkLogV2Error, ensureLogLocalSchemaV2, getProfilePublicV2, getProfileRowV2, upsertProfileV2
} from './logLocalStoreV2.js';

/**
 * M1.2 设备同步分区与加密材料。
 * K = (serverInstanceId, workspaceId, memberUuid, deviceId)，各表以规范编码保存。
 * 每工作区/设备独立密钥与令牌只存本机非同步私有目录（0700/0600），绝不写 SQLite 主库或坚果云。
 */

export function workLogV2PrivateRoot(): string {
  return path.resolve(process.env.TEAM_COLLAB_DATA_ROOT || path.join(os.homedir(), '.litigation-harness', 'team-collab'));
}

export function workLogPartitionKey(input: {
  serverInstanceId: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
}): string {
  // 规范编码：JSON 数组避免分隔符注入与歧义。
  return JSON.stringify([
    input.serverInstanceId.normalize('NFC'),
    input.workspaceId.normalize('NFC'),
    input.memberUuid.normalize('NFC'),
    input.deviceId.normalize('NFC')
  ]);
}

function pathWithin(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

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

function assertNoSymlinkComponents(root: string): void {
  const target = pathForComponentChecks(root);
  const parsed = path.parse(target);
  let current = parsed.root;
  for (const segment of target.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new WorkLogV2Error('工作日志 V2 私有配置路径逐级必须是真实目录，不能包含符号链接', 500, 'UNSAFE_PRIVATE_PATH');
    }
  }
}

export function assertLogV2PrivateDirectory(root: string, checkPermissions = true): string | null {
  if (isInsideNutstoreSyncRoot(root).inside) {
    throw new WorkLogV2Error('工作日志 V2 凭据与密钥不得存放在坚果云同步目录', 500, 'NUTSTORE_FORBIDDEN');
  }
  assertNoSymlinkComponents(root);
  const checkedRoot = pathForComponentChecks(root);
  let existing = checkedRoot;
  let stat = fs.lstatSync(existing, { throwIfNoEntry: false });
  while (!stat) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new WorkLogV2Error('工作日志 V2 私有配置目录缺少可用父目录', 500, 'UNSAFE_PRIVATE_PATH');
    existing = parent;
    stat = fs.lstatSync(existing, { throwIfNoEntry: false });
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new WorkLogV2Error('工作日志 V2 私有配置父目录无效', 500, 'UNSAFE_PRIVATE_PATH');
  const realExisting = fs.realpathSync.native(existing);
  const realRoot = path.resolve(realExisting, path.relative(existing, checkedRoot));
  if (isInsideNutstoreSyncRoot(realRoot).inside) {
    throw new WorkLogV2Error('工作日志 V2 凭据真实目录不得位于坚果云同步位置', 500, 'NUTSTORE_FORBIDDEN');
  }
  const rootStat = fs.lstatSync(checkedRoot, { throwIfNoEntry: false });
  if (!rootStat) return null;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new WorkLogV2Error('工作日志 V2 私有配置目录必须是真实目录', 500, 'UNSAFE_PRIVATE_PATH');
  }
  if (checkPermissions && process.platform !== 'win32' && (rootStat.mode & 0o077)) {
    throw new WorkLogV2Error('工作日志 V2 私有配置父目录权限不得向其他用户开放', 500, 'UNSAFE_PRIVATE_PATH');
  }
  return realRoot;
}

interface CredentialRecord {
  key: string;
  token: string;
  baseUrl: string;
  serverInstanceId: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  tokenExpiresAt?: string;
}

interface CredentialStore {
  version: 1;
  profiles: Record<string, CredentialRecord>;
}

function credentialFile(root: string): string {
  return path.join(root, 'log-v2-credentials.json');
}

function readCredentialStore(root: string): CredentialStore {
  const realRoot = assertLogV2PrivateDirectory(root);
  if (!realRoot) return { version: 1, profiles: {} };
  const file = credentialFile(realRoot);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { version: 1, profiles: {} };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new WorkLogV2Error('工作日志 V2 凭据文件必须是非符号链接普通文件', 500, 'UNSAFE_PRIVATE_PATH');
  }
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, profiles: {} };
    throw error;
  }
  try {
    const fileStat = fs.fstatSync(fd);
    if (!fileStat.isFile()) throw new WorkLogV2Error('工作日志 V2 凭据文件无效', 500, 'UNSAFE_PRIVATE_PATH');
    if (process.platform !== 'win32' && (fileStat.mode & 0o077)) {
      throw new WorkLogV2Error('工作日志 V2 凭据文件权限必须为 0600', 500, 'UNSAFE_PRIVATE_PATH');
    }
    assertLogV2PrivateDirectory(root);
    const parsed = JSON.parse(fs.readFileSync(fd, 'utf8')) as Partial<CredentialStore>;
    return {
      version: 1,
      profiles: parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {}
    };
  } finally {
    fs.closeSync(fd);
  }
}

function writeCredentialStore(root: string, store: CredentialStore): void {
  assertLogV2PrivateDirectory(root, false);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(root, 0o700);
  const realRoot = assertLogV2PrivateDirectory(root)!;
  const file = credentialFile(realRoot);
  const temp = path.join(realRoot, `.log-v2-credentials-${process.pid}-${Date.now()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(fd, JSON.stringify(store, null, 2), 'utf8');
    fs.fsyncSync(fd);
    const tempStat = fs.fstatSync(fd);
    if (!tempStat.isFile() || (process.platform !== 'win32' && (tempStat.mode & 0o077))) {
      throw new WorkLogV2Error('工作日志 V2 临时凭据文件权限必须为 0600', 500, 'UNSAFE_PRIVATE_PATH');
    }
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
    const finalStat = fs.lstatSync(file);
    if (finalStat.isSymbolicLink() || !finalStat.isFile()) {
      throw new WorkLogV2Error('工作日志 V2 最终凭据文件必须是非符号链接普通文件', 500, 'UNSAFE_PRIVATE_PATH');
    }
    if (process.platform !== 'win32' && (finalStat.mode & 0o077)) {
      throw new WorkLogV2Error('工作日志 V2 最终凭据文件权限必须为 0600', 500, 'UNSAFE_PRIVATE_PATH');
    }
    assertLogV2PrivateDirectory(root);
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
}

function keyRefFor(key: Buffer): string {
  return `v2-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

export function getProfileCredential(profileId: string): { key: Buffer; token: string; baseUrl: string; tokenExpiresAt?: string } {
  const store = readCredentialStore(workLogV2PrivateRoot());
  const record = store.profiles[profileId];
  if (!record) throw new WorkLogV2Error('本机缺少该分区的加密材料或凭据', 503, 'PROFILE_CREDENTIAL_MISSING');
  const key = Buffer.from(record.key, 'base64');
  if (key.length !== 32) throw new WorkLogV2Error('本机分区密钥长度无效', 500, 'INVALID_LOCAL_KEY');
  if (typeof record.baseUrl !== 'string' || !record.baseUrl) throw new WorkLogV2Error('本机缺少服务地址', 503, 'PROFILE_CREDENTIAL_MISSING');
  return { key, token: record.token, baseUrl: record.baseUrl, ...(record.tokenExpiresAt ? { tokenExpiresAt: record.tokenExpiresAt } : {}) };
}

export function getProfileKey(profileId: string): Buffer {
  return getProfileCredential(profileId).key;
}

export function updateProfileCredential(profileId: string, patch: { token?: string; baseUrl?: string; tokenExpiresAt?: string }): void {
  const root = workLogV2PrivateRoot();
  const store = readCredentialStore(root);
  const record = store.profiles[profileId];
  if (!record) throw new WorkLogV2Error('本机缺少该分区的加密材料', 503, 'PROFILE_CREDENTIAL_MISSING');
  store.profiles[profileId] = {
    ...record,
    ...(patch.token !== undefined ? { token: patch.token } : {}),
    ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
    ...(patch.tokenExpiresAt !== undefined ? { tokenExpiresAt: patch.tokenExpiresAt } : {})
  };
  writeCredentialStore(root, store);
}

/**
 * 绑定或复用 K 分区：同一 K 重用同一个 profileId 与密钥，换服务实例、换人、换设备或换号必须新建分区。
 */
export function bindOrReuseWorkLogProfileV2(db: DatabaseSync, input: {
  serverInstanceId: string;
  workspaceId: string;
  memberUuid: string;
  deviceId: string;
  accountRef: string;
  spaceKind: 'personal' | 'team';
  baseUrl: string;
  token: string;
  tokenExpiresAt?: string;
  featureFlags: WorkLogFeatureFlags;
}): WorkLogProfileInfo {
  ensureLogLocalSchemaV2(db);
  const existingByK = db.prepare(`
    SELECT * FROM log_profiles_v2
    WHERE server_instance_id=? AND workspace_id=? AND member_uuid=? AND device_id=?
  `).get(input.serverInstanceId, input.workspaceId, input.memberUuid, input.deviceId) as { profile_id: string; key_ref: string } | undefined;
  const root = workLogV2PrivateRoot();
  const store = readCredentialStore(root);
  let profileId: string;
  let key: Buffer;
  if (existingByK) {
    profileId = existingByK.profile_id;
    const record = store.profiles[profileId];
    if (!record) throw new WorkLogV2Error('该同步分区缺少本机密钥，拒绝重建密钥导致草稿丢失', 500, 'PROFILE_KEY_MISSING');
    key = Buffer.from(record.key, 'base64');
    if (key.length !== 32) throw new WorkLogV2Error('本机分区密钥长度无效', 500, 'INVALID_LOCAL_KEY');
  } else {
    profileId = randomUUID();
    key = randomBytes(32);
  }
  store.profiles[profileId] = {
    key: key.toString('base64'),
    token: input.token,
    baseUrl: input.baseUrl,
    serverInstanceId: input.serverInstanceId,
    workspaceId: input.workspaceId,
    memberUuid: input.memberUuid,
    deviceId: input.deviceId,
    ...(input.tokenExpiresAt ? { tokenExpiresAt: input.tokenExpiresAt } : {})
  };
  writeCredentialStore(root, store);
  const { profile } = upsertProfileV2(db, {
    profileId,
    serverInstanceId: input.serverInstanceId,
    workspaceId: input.workspaceId,
    memberUuid: input.memberUuid,
    deviceId: input.deviceId,
    accountRef: input.accountRef,
    spaceKind: input.spaceKind,
    keyRef: keyRefFor(key),
    featureFlags: input.featureFlags
  });
  return profile;
}

/** 测试或受控维护：读取分区元数据但不返回密钥与令牌。 */
export function listWorkLogProfiles(db: DatabaseSync): WorkLogProfileInfo[] {
  ensureLogLocalSchemaV2(db);
  const rows = db.prepare('SELECT profile_id FROM log_profiles_v2 ORDER BY created_at DESC').all() as Array<{ profile_id: string }>;
  return rows.map((row) => getProfilePublicV2(db, row.profile_id)).filter((item): item is WorkLogProfileInfo => Boolean(item));
}

export function getWorkLogProfile(db: DatabaseSync, profileId: string): WorkLogProfileInfo | null {
  return getProfilePublicV2(db, profileId);
}

export function requireWorkLogProfileRow(db: DatabaseSync, profileId: string) {
  ensureLogLocalSchemaV2(db);
  const row = getProfileRowV2(db, profileId);
  if (!row) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  return row;
}
