import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATION_FIXTURE_MARKER } from './types.js';

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): unknown {
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

export function semanticHash(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function assertSyntheticFixtureRoot(input: string): string {
  if (!path.isAbsolute(input)) throw new Error('fixtureRoot 必须是显式绝对路径');
  const root = path.resolve(input).normalize('NFC');
  const stat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('fixtureRoot 必须是普通目录且不能是软链');
  const marker = path.join(root, MIGRATION_FIXTURE_MARKER);
  const markerStat = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!markerStat?.isFile() || markerStat.isSymbolicLink() || markerStat.size > 4096) {
    throw new Error(`fixtureRoot 缺少有效的 ${MIGRATION_FIXTURE_MARKER} 合成标记`);
  }
  const parsed = JSON.parse(fs.readFileSync(marker, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed as Record<string, unknown>).synthetic !== true ||
      (parsed as Record<string, unknown>).kind !== 'collab-migration-fixture') {
    throw new Error('仅允许读取明确标记的 synthetic collab-migration-fixture');
  }
  return root;
}

export function fixturePath(root: string, input: string): string {
  if (!input.trim() || input.includes('\0')) throw new Error('fixture 路径不能为空');
  const resolved = path.resolve(path.isAbsolute(input) ? input : path.join(root, input)).normalize('NFC');
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('fixture 输入必须指向 fixtureRoot 内的非根路径');
  }
  return resolved;
}

export interface SafeReadResult {
  kind: 'ok' | 'missing' | 'symlink' | 'oversize' | 'not_file';
  sizeBytes: number;
  data?: Buffer;
}

/** Read a regular file without following links or reading oversized content. */
export function safeReadFile(file: string, maxBytes: number): SafeReadResult {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { kind: 'missing', sizeBytes: 0 };
  if (stat.isSymbolicLink()) return { kind: 'symlink', sizeBytes: stat.size };
  if (!stat.isFile()) return { kind: 'not_file', sizeBytes: stat.size };
  if (stat.size > maxBytes) return { kind: 'oversize', sizeBytes: stat.size };
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const current = fs.fstatSync(fd);
    if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) {
      throw new Error('fixture 文件在读取时发生变化');
    }
    const data = fs.readFileSync(fd);
    if (data.byteLength !== stat.size) throw new Error('fixture 文件读取长度不一致');
    return { kind: 'ok', sizeBytes: stat.size, data };
  } finally {
    fs.closeSync(fd);
  }
}

export interface FixtureFileEntry {
  absolutePath: string;
  relativePath: string;
  stat: fs.Stats;
}

/** Bounded only by the explicitly supplied fixture tree; never follows a symlink. */
export function walkFixtureFiles(root: string): FixtureFileEntry[] {
  const result: FixtureFileEntry[] = [];
  const visit = (directory: string, prefix: string): void => {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      result.push({ absolutePath: directory, relativePath: prefix, stat });
      return;
    }
    if (!stat.isDirectory()) throw new Error('配置的 fixture 扫描根必须是普通目录');
    for (const name of fs.readdirSync(directory).sort((a, b) => a.normalize('NFC').localeCompare(b.normalize('NFC')))) {
      const absolutePath = path.join(directory, name);
      const relativePath = path.posix.join(prefix.split(path.sep).join('/'), name);
      const child = fs.lstatSync(absolutePath);
      if (child.isDirectory() && !child.isSymbolicLink()) visit(absolutePath, relativePath);
      else result.push({ absolutePath, relativePath, stat: child });
    }
  };
  visit(root, '');
  return result;
}

export function withinFixture(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative.length > 0 && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
