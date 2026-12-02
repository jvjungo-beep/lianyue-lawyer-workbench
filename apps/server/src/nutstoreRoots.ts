import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NutstoreRootDiscovery, NutstoreSyncRoot } from '@litigation/shared';

const DEFAULT_NUTSTORE_DB = path.join(os.homedir(), '.nutstore', 'db', 'nutstore.db');
const CACHE_TTL_MS = 10_000;

export interface DiscoverNutstoreRootsOptions {
  dbPath?: string;
  /** 非坚果云律师的兜底：本机案卷根目录也会加入可用扫描根。 */
  storageRoot?: string;
  forceRefresh?: boolean;
}

interface CacheEntry {
  key: string;
  at: number;
  value: NutstoreRootDiscovery;
}

let cache: CacheEntry | null = null;

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function volumeNutstoreCandidates(): string[] {
  const candidates: string[] = [];
  try {
    for (const volume of fs.readdirSync('/Volumes', { withFileTypes: true })) {
      if (!volume.isDirectory() || volume.name.startsWith('.')) continue;
      const base = path.join('/Volumes', volume.name);
      candidates.push(path.join(base, 'Nutstore Files'));
      candidates.push(path.join(base, 'Nuts'));
    }
  } catch {
    // /Volumes not readable: keep only home candidates.
  }
  return candidates;
}

function fallbackNutstoreRoots(): string[] {
  return Array.from(new Set([
    path.join(os.homedir(), 'Nutstore Files'),
    ...volumeNutstoreCandidates()
  ]));
}

function readRootsFromNutstoreDb(dbPath: string, warnings: string[]): string[] {
  const roots: string[] = [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'sndconfig%'")
      .all() as Array<{ name: string }>;
    for (const table of tables) {
      const tableName = String(table.name || '');
      if (!/^sndconfig[a-f0-9]+$/i.test(tableName)) continue;
      try {
        const row = db.prepare(`SELECT value FROM "${tableName}" WHERE key='sandbox_name'`).get() as
          { value?: unknown } | undefined;
        if (!row?.value) continue;
        const parsed = JSON.parse(String(row.value)) as { absPath?: unknown };
        if (typeof parsed.absPath === 'string' && path.isAbsolute(parsed.absPath)) {
          roots.push(parsed.absPath);
        }
      } catch (error) {
        warnings.push(`读取坚果云同步目录记录失败（${tableName}）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    db.close();
  }
  return roots;
}

/**
 * 从坚果云本机数据库读取所有同步文件夹：
 * - `~/.nutstore/db/nutstore.db` 的 `sndconfig%` 表中 `sandbox_name` 是
 *   `{id, absPath, magic}` JSON，absPath 即该同步文件夹在磁盘上的真实路径。
 * - 数据库不可读/不存在时回退到常见目录（用户目录下的 Nutstore Files、
 *   各外置卷下的 Nutstore Files 和 Nuts）。
 * - 只读打开，绝不修改坚果云数据库，也不返回账号、token 等敏感信息。
 */
export function discoverNutstoreSyncRoots(options: DiscoverNutstoreRootsOptions = {}): NutstoreRootDiscovery {
  const dbPath = path.resolve(options.dbPath?.trim() || process.env.NUTSTORE_DB_PATH?.trim() || DEFAULT_NUTSTORE_DB);
  const storageRoot = options.storageRoot ? path.resolve(options.storageRoot) : '';
  const cacheKey = `${dbPath}|${storageRoot}`;
  if (!options.forceRefresh && cache && cache.key === cacheKey && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  const warnings: string[] = [];
  const byPath = new Map<string, NutstoreSyncRoot>();
  const add = (rawPath: string, kind: NutstoreSyncRoot['kind']): void => {
    const resolved = path.resolve(rawPath);
    if (byPath.has(resolved)) {
      // 同时被识别为坚果云目录和本机存储根时，优先保留坚果云语义。
      if (kind === 'nutstore') {
        const existing = byPath.get(resolved)!;
        byPath.set(resolved, { ...existing, kind: 'nutstore' });
      }
      return;
    }
    byPath.set(resolved, {
      path: resolved,
      name: path.basename(resolved) || resolved,
      kind,
      available: isDirectory(resolved)
    });
  };

  let source: NutstoreRootDiscovery['source'] = 'nutstore-db';
  if (fs.existsSync(dbPath)) {
    try {
      const roots = readRootsFromNutstoreDb(dbPath, warnings);
      for (const root of roots) add(root, 'nutstore');
      if (!roots.length) warnings.push('坚果云数据库已打开，但没有读到同步目录记录');
    } catch (error) {
      source = 'fallback';
      warnings.push(`读取坚果云数据库失败，改用常见目录：${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    source = 'fallback';
    warnings.push(`未找到坚果云数据库：${dbPath}`);
  }

  if (byPath.size === 0) {
    // 数据库缺失、损坏或没有同步目录记录时，退回常见目录；仍为空则明确告警。
    source = 'fallback';
    for (const candidate of fallbackNutstoreRoots()) {
      if (isDirectory(candidate)) add(candidate, 'nutstore');
    }
    if (byPath.size === 0) warnings.push('未发现可用的坚果云同步文件夹');
  }

  if (storageRoot) add(storageRoot, 'storage');

  const roots = Array.from(byPath.values()).sort((left, right) => {
    if (left.available !== right.available) return left.available ? -1 : 1;
    if (left.kind !== right.kind) return left.kind === 'nutstore' ? -1 : 1;
    return left.path.localeCompare(right.path, 'zh-CN');
  });

  const value: NutstoreRootDiscovery = {
    ok: true,
    source,
    dbPath: fs.existsSync(dbPath) ? dbPath : undefined,
    roots,
    warnings
  };
  cache = { key: cacheKey, at: Date.now(), value };
  return value;
}
