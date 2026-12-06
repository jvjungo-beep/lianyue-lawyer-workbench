import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runtimeConfig } from './config.js';
import { discoverNutstoreSyncRoots } from './nutstoreRoots.js';

export const SYNC_ROOT_EXCLUSION_MARKER = '_工作台-排除同步文件夹.json';
const LOCAL_EXCLUSIONS_FILE = '.excluded-sync-roots.json';
const CACHE_TTL_MS = 5_000;

export interface ExcludedSyncRoot {
  path: string;
  excludedAt: string;
  source: 'local' | 'nutstore';
}

interface LocalExclusionsFile {
  schemaVersion: 1;
  roots: ExcludedSyncRoot[];
}

let cache: { storageRoot: string; at: number; value: ExcludedSyncRoot[]; matchingPaths: string[] } | null = null;

export function syncRootExclusionMarkerPath(rootPath: string): string {
  return path.join(rootPath, SYNC_ROOT_EXCLUSION_MARKER);
}

function localExclusionsPath(): string {
  return path.join(runtimeConfig.caseStorageRoot, LOCAL_EXCLUSIONS_FILE);
}

function atomicWrite(filePath: string, content: string): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temporary, { force: true });
  }
}

function readLocalExclusions(): ExcludedSyncRoot[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(localExclusionsPath(), 'utf-8')) as Partial<LocalExclusionsFile>;
    if (!Array.isArray(parsed.roots)) return [];
    return parsed.roots
      .filter((item): item is ExcludedSyncRoot =>
        Boolean(item && typeof item.path === 'string' && path.isAbsolute(item.path)))
      .map((item) => ({
        path: path.resolve(item.path),
        excludedAt: typeof item.excludedAt === 'string' ? item.excludedAt : new Date().toISOString(),
        source: 'local' as const
      }));
  } catch {
    return [];
  }
}

function writeLocalExclusions(roots: ExcludedSyncRoot[]): void {
  const payload: LocalExclusionsFile = {
    schemaVersion: 1,
    roots: roots.map((item) => ({
      path: path.resolve(item.path),
      excludedAt: item.excludedAt,
      source: 'local'
    }))
  };
  atomicWrite(localExclusionsPath(), `${JSON.stringify(payload, null, 2)}\n`);
  cache = null;
}

export function isPathInside(rootPath: string, candidate: string): boolean {
  const root = path.resolve(rootPath);
  const target = path.resolve(candidate);
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * 本机排除的同步根 + 坚果云同步根目录里带排除标记的根。
 * 标记随坚果云同步，另一台电脑即使路径前缀不同，也能从自己的同步根发现。
 */
export function listExcludedSyncRoots(): ExcludedSyncRoot[] {
  const storageRoot = path.resolve(runtimeConfig.caseStorageRoot);
  if (cache && cache.storageRoot === storageRoot && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const byPath = new Map<string, ExcludedSyncRoot>();
  for (const item of readLocalExclusions()) byPath.set(path.resolve(item.path), item);

  try {
    const discovery = discoverNutstoreSyncRoots({
      storageRoot: runtimeConfig.caseStorageRoot,
      forceRefresh: true
    });
    for (const root of discovery.roots) {
      if (!root.available) continue;
      const markerPath = syncRootExclusionMarkerPath(root.path);
      if (!fs.existsSync(markerPath)) continue;
      const resolved = path.resolve(root.path);
      if (!byPath.has(resolved)) {
        let excludedAt = new Date().toISOString();
        try {
          const marker = JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as { excludedAt?: unknown };
          if (typeof marker.excludedAt === 'string') excludedAt = marker.excludedAt;
        } catch { /* marker unreadable: still hide the root */ }
        byPath.set(resolved, { path: resolved, excludedAt, source: 'nutstore' });
      }
    }
  } catch {
    // 坚果云目录不可读时保留本机排除清单，不影响主界面。
  }

  const value = Array.from(byPath.values()).sort((left, right) => left.path.localeCompare(right.path, 'zh-CN'));
  const matchingPaths = new Set(value.map((item) => item.path));
  for (const item of value) {
    try { matchingPaths.add(fs.realpathSync(item.path)); } catch { /* Keep the saved path while a disk is offline. */ }
  }
  cache = { storageRoot, at: Date.now(), value, matchingPaths: [...matchingPaths] };
  return value;
}

export function isCaseUnderExcludedSyncRoot(caseRootPath: string): boolean {
  listExcludedSyncRoots();
  const roots = cache?.matchingPaths || [];
  if (roots.some(root => isPathInside(root, caseRootPath))) return true;
  if (!roots.length) return false;
  try {
    const real = fs.realpathSync(caseRootPath);
    return real !== path.resolve(caseRootPath) && roots.some(root => isPathInside(root, real));
  } catch {
    return false;
  }
}

export const isScanRootExcluded = isCaseUnderExcludedSyncRoot;

export function excludeSyncRoot(rootPath: string, note?: string): ExcludedSyncRoot {
  const resolved = path.resolve(rootPath);
  const fsRoot = path.parse(resolved).root;
  const home = path.resolve(os.homedir());
  const storageRoot = path.resolve(runtimeConfig.caseStorageRoot);
  if (resolved === fsRoot || resolved === home || isPathInside(resolved, storageRoot)) {
    throw Object.assign(new Error(`不能排除系统根目录、用户主目录或案卷存储根目录：${resolved}`), { statusCode: 400 });
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`同步文件夹不存在或不可访问：${resolved}`);
  }
  const excludedAt = new Date().toISOString();
  atomicWrite(syncRootExclusionMarkerPath(resolved), `${JSON.stringify({
    schemaVersion: 1,
    excluded: true,
    excludedAt,
    note: note?.trim() || '该同步文件夹及其子文件夹中的案件不在工作台看板显示'
  }, null, 2)}\n`);

  const roots = readLocalExclusions().filter((item) => path.resolve(item.path) !== resolved);
  roots.push({ path: resolved, excludedAt, source: 'local' });
  writeLocalExclusions(roots);
  cache = null;
  return { path: resolved, excludedAt, source: 'local' };
}

export function restoreSyncRoot(rootPath: string): void {
  const resolved = path.resolve(rootPath);
  fs.rmSync(syncRootExclusionMarkerPath(resolved), { force: true });
  writeLocalExclusions(readLocalExclusions().filter((item) => path.resolve(item.path) !== resolved));
  cache = null;
}
