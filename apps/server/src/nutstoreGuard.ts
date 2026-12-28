import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { discoverNutstoreSyncRoots } from './nutstoreRoots.js';
import { retireSyncFile, syncFileCleanup } from './syncFileCleanup.js';
import { windowsProtectedFiles } from './windowsProtectedFiles.js';

export interface NutstoreCheckOptions {
  /** 测试或调用方可显式注入已知坚果云同步根列表；缺省时自动读取本机坚果云同步根。 */
  roots?: string[];
}

export interface NutstoreCheckResult {
  inside: boolean;
  matchedRoot?: string;
}

const IGNORED_EXACT_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const CONFLICT_COPY_RE = /(?:\(\s*[^()]*冲突副本[^()]*\)|冲突副本|conflicted copy)/iu;
const TEMP_SUFFIX_RE = /\.(?:tmp|partial|writing|crdownload|part)$/i;

const NON_FILE_URI_RE = /[a-z][a-z0-9+.-]{1,}:\/\/[a-z0-9\-._~:\/?#@!$&*+,;=%]*/giu;
class LocalPathPattern extends RegExp {
  override test(value: string): boolean {
    // 掩码非 file URI，避免把 URI host/path 中的 users、tmp、~ 等当作本机路径。
    // scheme 至少两位，故 C:// 仍按 Windows drive 处理；file:// 则保留并明确拦截。
    const masked = value.replace(NON_FILE_URI_RE, match => /^file:\/\//i.test(match) ? match : ' '.repeat(match.length));
    return super.test(masked);
  }
}

/**
 * 共享日志与待办共用的本机绝对路径检测；普通 URI、相对路径和案号不属于本机路径。
 * 保守边界：中文紧邻只接受可判定的 POSIX 系统根目录；中文首段 + ASCII 子目录
 * 与相对路径无法无歧义区分，不按绝对路径处理。其他 POSIX 路径须有明确分隔符。
 */
export const localPath = new LocalPathPattern(/(?:(?<![a-z])[a-z]:[\\/]|\\\\[^\\]+\\|file:\/\/|~(?:[a-z0-9._-]+)?[\\/]|\/\/[^/\s]+[\\/]|\p{Script=Han}\/(?:Users|Volumes|tmp|var|etc|opt|usr|home|private|root|Applications|System|bin|mnt|media|srv)(?:[\\/]|$)|(?:^|[\s"',;（(：:=)\]\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u3010\u3011\u300a\u300b\u3008\u3009\uff0c\u3002\uff1b\uff1a\uff01\uff1f\u3001\u2026\u2014\uff08\uff09\uff3b\uff3d])\/(?:[^/\s]+\/)+)/iu);

/** 跨机路径与名称统一转 NFC，避免 macOS NFD 与 Windows NFC 哈希/比对不一致。 */
export function normalizeSyncPathNFC(targetPath: string): string {
  return path.resolve(targetPath).normalize('NFC');
}

export function normalizeSyncNameNFC(name: string): string {
  return name.trim().normalize('NFC');
}

/** 识别坚果云或常见网盘产生的冲突副本文件名。 */
export function isNutstoreConflictFileName(name: string): boolean {
  return CONFLICT_COPY_RE.test(normalizeSyncNameNFC(name));
}

/**
 * 识别同步目录中应被扫描器/读模型忽略的噪音文件：
 * - 隐藏文件（.*）
 * - Office 临时锁文件（~$*）
 * - 临时后缀（.tmp/.partial/.writing/.part/.crdownload）
 * - 系统元数据（.DS_Store / Thumbs.db / desktop.ini）
 * - 坚果云冲突副本（供冲突诊断上报，绝不静默删除或覆盖原记录）
 */
export function isIgnoredSyncNoiseFile(name: string): boolean {
  const trimmed = normalizeSyncNameNFC(name);
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (trimmed.startsWith('.') || trimmed.startsWith('~$')) return true;
  if (IGNORED_EXACT_NAMES.has(lower)) return true;
  if (TEMP_SUFFIX_RE.test(lower)) return true;
  if (isNutstoreConflictFileName(trimmed)) return true;
  return false;
}

function caseFold(value: string): string {
  return process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;
}

/**
 * 解析真实路径：对尚不存在的目标，向上找到最近存在的祖先做 native realpath，
 * 再拼回剩余相对段并统一 NFC。避免“先 mkdir 后校验”以及软链/大小写绕过。
 */
export function canonicalPathForGuard(targetPath: string): string {
  const absolute = path.resolve(targetPath);
  let current = absolute;
  const tail: string[] = [];
  while (true) {
    try {
      const real = fs.realpathSync.native(current);
      return path.join(real, ...tail).normalize('NFC');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        // 无权限等异常时保留已解析部分，避免误放行。
        return absolute.normalize('NFC');
      }
      const parent = path.dirname(current);
      if (parent === current) return absolute.normalize('NFC');
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

function pathWithinRoot(targetNfc: string, rootNfc: string): boolean {
  if (!rootNfc) return false;
  const target = caseFold(targetNfc);
  const root = caseFold(rootNfc);
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target === root || target.startsWith(prefix);
}

function knownNutstoreRoots(options?: NutstoreCheckOptions): string[] {
  if (options?.roots) {
    return Array.from(new Set(options.roots.filter(Boolean).flatMap((root) => {
      const normalized = normalizeSyncPathNFC(root);
      return [normalized, canonicalPathForGuard(root)];
    })));
  }
  try {
    const discovered = discoverNutstoreSyncRoots();
    return Array.from(new Set(discovered.roots
      .filter((item) => item.kind === 'nutstore')
      .flatMap((item) => {
        const normalized = normalizeSyncPathNFC(item.path);
        return [normalized, canonicalPathForGuard(item.path)];
      })));
  } catch {
    return [];
  }
}

/** 供案件重定位等模块判断是否试图把案件放到顶层同步根本身。 */
export function listKnownNutstoreRootsForProtection(options?: NutstoreCheckOptions): string[] {
  return knownNutstoreRoots(options);
}

/**
 * 判断指定路径是否落在坚果云同步目录内：
 * 1) 优先匹配本机坚果云数据库（或注入列表）中的真实同步根；
 * 2) 兜底检测路径段是否包含典型的 `Nutstore Files` 目录段。
 */
export function isInsideNutstoreSyncRoot(
  targetPath: string,
  options?: NutstoreCheckOptions
): NutstoreCheckResult {
  const normalized = normalizeSyncPathNFC(targetPath);
  const canonical = canonicalPathForGuard(targetPath);
  for (const root of knownNutstoreRoots(options)) {
    if (pathWithinRoot(normalized, root) || pathWithinRoot(canonical, root)) {
      return { inside: true, matchedRoot: root };
    }
  }
  for (const candidate of [normalized, canonical]) {
    const segments = candidate.split(path.sep).filter(Boolean);
    const nutstoreIndex = segments.findIndex((seg) => seg.toLowerCase() === 'nutstore files');
    if (nutstoreIndex >= 0) {
      const matchedRoot = `${path.sep}${segments.slice(0, nutstoreIndex + 1).join(path.sep)}`;
      return { inside: true, matchedRoot };
    }
  }
  return { inside: false };
}

/** 校验单人 SQLite 主库根目录不得位于坚果云同步目录内（红线 N1）。 */
export function assertSafeLocalSqliteRoot(targetPath: string, options?: NutstoreCheckOptions): void {
  const check = isInsideNutstoreSyncRoot(targetPath, options);
  if (check.inside) {
    const error = new Error(
      `台账数据库目录不能放在坚果云同步目录内（命中：${check.matchedRoot}），请改选本机非同步目录以避免 SQLite WAL 坏库与密钥外泄`
    ) as Error & { statusCode?: number };
    error.statusCode = 400;
    throw error;
  }
}

function fsyncDirBestEffort(dirPath: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dirPath, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch {
    // 部分文件系统不支持目录 fsync，忽略即可。
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export interface AtomicPublishOptions {
  /** 默认 true（旧调用保持递归建父目录）；新增按案路径传 false，禁止在已失挂的根下重建目录。 */
  createParents?: boolean;
}

/**
 * 将一次同步操作固定在已核对的目录实体。回调只可拼接其直接子项，不能保存或异步复用路径。
 * macOS 以卷号和文件号寻址，Linux 以持有的目录描述符寻址，Windows 固定卷及每一级父目录。
 * 不可用时不回退到可能已换主的原路径。
 */
export function withVerifiedSyncDirectory<T>(dir: string, recheck: () => void, run: (stableDir: string) => T): T {
  recheck();
  let fd: number | undefined;
  let release: (() => void) | undefined;
  try {
    let stableDir: string;
    try {
      let held: fs.BigIntStats;
      if (process.platform === 'win32') {
        held = fs.lstatSync(dir, { bigint: true });
        ({ stableDir, close: release } = windowsProtectedFiles.pin(dir));
      } else {
        fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        held = fs.fstatSync(fd, { bigint: true });
        if (process.platform === 'darwin') stableDir = '/.vol/' + held.dev + '/' + held.ino;
        else if (process.platform === 'linux') stableDir = '/proc/self/fd/' + fd;
        else throw new Error('平台不支持目录实体寻址');
      }
      if (!held.isDirectory() || !held.ino) throw new Error('目录没有稳定文件号');
      for (const location of [stableDir, dir]) {
        const stat = fs.statSync(location, { bigint: true });
        if (!stat.isDirectory() || stat.dev !== held.dev || stat.ino !== held.ino) throw new Error('目录实体不一致');
      }
    } catch (cause) {
      recheck();
      const hint = process.platform === 'win32' ? '，请检查程序原生依赖并选择无重解析点的本机固定 NTFS 目录' : '，请核对并选择支持的本机目录';
      throw Object.assign(new Error('保存目录不可用或不支持稳定目录寻址' + hint, { cause }), {
        code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
      });
    }
    recheck();
    return run(stableDir);
  } finally {
    release?.();
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function syncFileIdentity(stat: fs.BigIntStats) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

/**
 * 仅在 withVerifiedSyncDirectory 内对固定目录的直接子项使用。版本应在发布时取自本批文件，
 * 不得临删除时从路径重新认领。expected 为原字节或十六进制 SHA-256。
 * 共享名称可能在最后一次检查后换主，先移入独占空目录，再核实实际移入的实体与内容。
 * 如另有唯一、已核实且应保留的硬链接，传入同样由调用方固定的 retainedLink；其余多链接不清理。
 */
export function discardVerifiedSyncFile(
  file: string, version: string, expected: Buffer | string, retainedLink?: string
): void {
  syncFileCleanup.prepare(path.dirname(file));
  const matches = (candidate: string) => {
    const stat = fs.lstatSync(candidate, { bigint: true, throwIfNoEntry: false });
    return stat?.isFile() && stat.ino && syncFileIdentity(stat) === version;
  };
  try {
    if (!matches(file)) throw new Error('文件已变更');
    if (retainedLink && (retainedLink === file || !matches(retainedLink))) throw new Error('保留链接已变化');
    const id = randomUUID();
    const { dir, created } = syncFileCleanup.isolate(path.dirname(file), id);
    const check = () => {
      const stat = fs.lstatSync(dir, { bigint: true });
      if (!stat.isDirectory() || stat.dev !== created.dev || stat.ino !== created.ino) throw new Error('隔离目录已变更');
    };
    try {
      withVerifiedSyncDirectory(dir, check, stable => {
        const claimed = path.join(stable, id + '.tmp');
        let preserved = claimed;
        const recoveryPath = () => {
          if (process.platform === 'darwin') preserved = path.join(path.dirname(file), '.cleanup-' + randomUUID() + '.tmp');
          return preserved;
        };
        fs.renameSync(file, claimed);
        try {
          if (!matches(claimed)) throw new Error('移入的文件已换主');
          const same = (bytes: Buffer) => Buffer.isBuffer(expected) ? bytes.equals(expected)
            : createHash('sha256').update(bytes).digest('hex') === expected;
          retireSyncFile(claimed, version, syncFileIdentity, same, recoveryPath, retainedLink);
        } catch (error) {
          // 只能以排他链接补回原名。有人接手时不覆盖，保留隔离件供人工核对。
          try { fs.linkSync(preserved, file); } catch { /* 同目录隐藏隔离件保留 */ }
          throw error;
        }
      });
    } finally {
      check();
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    }
  } catch (cause) {
    throw Object.assign(new Error('文件清理未完成，请核对原文件及同目录 .cleanup- 隐藏隔离件', { cause }), {
      code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
    });
  }
}

/**
 * 坚果云安全的不可变文件排他发布（红线 N4/N5）：
 * 1) 写入同目录隐藏临时文件（.tmp，坚果云及扫描器忽略）；
 * 2) fsync 落盘；
 * 3) 通过硬链接原子发布，目标若已存在直接报 409 拒绝覆盖。
 * 已由调用方建立并锁定归属的目录，复用其复核函数，清理临时文件也不得跟随换主路径。
 */
export function atomicPublishImmutableFile(
  targetPath: string,
  data: Buffer | string,
  recheckDirectory: () => void,
  options?: AtomicPublishOptions
): fs.BigIntStats;
export function atomicPublishImmutableFile(
  targetPath: string,
  data: Buffer | string,
  options?: AtomicPublishOptions
): void;
export function atomicPublishImmutableFile(
  targetPath: string,
  data: Buffer | string,
  recheckDirectory?: undefined,
  options?: AtomicPublishOptions
): void;
export function atomicPublishImmutableFile(
  targetPath: string,
  data: Buffer | string,
  recheckOrOptions?: (() => void) | AtomicPublishOptions,
  extraOptions: AtomicPublishOptions = {}
): fs.BigIntStats | void {
  const recheckDirectory = typeof recheckOrOptions === 'function' ? recheckOrOptions : undefined;
  const options = typeof recheckOrOptions === 'function' ? extraOptions : (recheckOrOptions ?? {});
  // 保留调用方已校验的原生路径，不做 NFC 重写，避免在区分 Unicode 规范形式的文件系统上写错目录。
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  if (recheckDirectory) {
    recheckDirectory();
  } else if (options.createParents !== false) {
    fs.mkdirSync(dir, { recursive: true });
  } else {
    let dirStat: fs.Stats;
    try {
      dirStat = fs.lstatSync(dir);
    } catch {
      const missing = new Error('不可变同步文件的目标目录不存在') as Error & { statusCode?: number };
      missing.statusCode = 503;
      throw missing;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      const unsafe = new Error('不可变同步文件的目标目录不是普通目录') as Error & { statusCode?: number };
      unsafe.statusCode = 409;
      throw unsafe;
    }
  }
  try {
    if (fs.lstatSync(resolved)) {
      const err = new Error(`不可变同步文件已存在，拒绝覆盖：${resolved}`) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }

  if (recheckDirectory) {
    return withVerifiedSyncDirectory(dir, recheckDirectory, (stableDir) => {
      syncFileCleanup.prepare(stableDir);
      return publishInDirectory(stableDir, path.join(stableDir, path.basename(resolved)), data, recheckDirectory);
    });
  }
  publishInDirectory(dir, resolved, data);
}

function publishInDirectory(dir: string, resolved: string, data: Buffer | string, recheckDirectory?: () => void): fs.BigIntStats | void {
  const tempPath = path.join(dir, `.${path.basename(resolved)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf-8') : data;
  let fd: number | undefined;
  let written: fs.BigIntStats | undefined;
  let linked = false;
  let cleaning = false;
  function discardTemp() {
    if (!recheckDirectory) return fs.unlinkSync(tempPath);
    cleaning = true;
    discardVerifiedSyncFile(tempPath, syncFileIdentity(written!), payload, linked ? resolved : undefined);
  }
  function checkTemp() {
    if (!recheckDirectory) return;
    recheckDirectory();
    const stat = fs.lstatSync(tempPath, { bigint: true, throwIfNoEntry: false });
    // Creating the link changes ctime and link count, but not mtime.
    if (!written || !stat || stat.dev !== written.dev || stat.ino !== written.ino ||
        stat.size !== written.size || stat.mtimeNs !== written.mtimeNs) {
      throw Object.assign(new Error('发布临时文件已改变，请人工核对'), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
    }
  }
  try {
    recheckDirectory?.();
    fd = fs.openSync(tempPath, 'wx', 0o600);
    recheckDirectory?.();
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    if (recheckDirectory) written = fs.fstatSync(fd, { bigint: true });
    fs.closeSync(fd);
    fd = undefined;
    if (written && process.platform === 'win32') {
      const open = written;
      written = undefined; // 未能证明关闭后的归属时，不按临时名清理。
      written = windowsProtectedFiles.closedTemp(tempPath, open, payload);
    }
    checkTemp();
    fs.linkSync(tempPath, resolved);
    linked = true;
    checkTemp();
    discardTemp();
    fsyncDirBestEffort(dir);
  } catch (error) {
    if (fd !== undefined) {
      try {
        if (recheckDirectory && !written) written = fs.fstatSync(fd, { bigint: true });
      } catch {
        throw Object.assign(new Error('临时文件状态不明，请人工核对'), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
      } finally {
        fs.closeSync(fd);
      }
    }
    if (!cleaning && (!recheckDirectory || written)) {
      checkTemp();
      try { discardTemp(); }
      catch {
        if (recheckDirectory) throw Object.assign(new Error('临时文件未能撤回，请人工核对'), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
      }
    }
    recheckDirectory?.();
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const conflict = new Error(`不可变同步文件已存在，拒绝覆盖：${resolved}`) as Error & { statusCode?: number };
      conflict.statusCode = 409;
      throw conflict;
    }
    throw error;
  }
  if (recheckDirectory && written) {
    recheckDirectory();
    // 原件身份来自写入句柄。建链及移除临时名会改变 ctime，只在证明为同一文件后交出最终版本。
    const matches = (stat: fs.BigIntStats | undefined) =>
      stat?.isFile() && stat.ino && syncFileIdentity(stat) === syncFileIdentity(written!);
    try {
      const before = fs.lstatSync(resolved, { bigint: true });
      if (!matches(before) || !fs.readFileSync(resolved).equals(payload)) throw new Error('发布原件已变化');
      const after = fs.lstatSync(resolved, { bigint: true });
      if (!matches(after) || before.ctimeNs !== after.ctimeNs) throw new Error('核对期间发布原件已变化');
      recheckDirectory();
      return after;
    } catch (cause) {
      throw Object.assign(new Error('无法确认发布原件，请核对正式文件及原保存目录', { cause }), {
        code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
      });
    }
  }
}

/** 序列化团队办案日志 Markdown（YAML Frontmatter + 纯文本正文）。 */
export function writeMarkdownFrontmatter(frontmatter: Record<string, unknown>, body: string): string {
  const lines = ['---'];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (!/^[a-zA-Z0-9_]+$/.test(key)) throw new Error(`Frontmatter 字段名非法：${key}`);
    if (value === undefined) continue;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '');
  const normalizedBody = body.replace(/\r\n/g, '\n');
  return `${lines.join('\n')}${normalizedBody.endsWith('\n') ? normalizedBody : `${normalizedBody}\n`}`;
}

/** 解析团队办案日志 Markdown（YAML Frontmatter + 纯文本正文）。 */
export function parseMarkdownFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    throw new Error('Markdown 日志缺少起始 Frontmatter 分隔符');
  }
  const endIndex = normalized.indexOf('\n---\n', 4);
  if (endIndex < 0) {
    throw new Error('Markdown 日志缺少结束 Frontmatter 分隔符');
  }
  const headerText = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 5).replace(/^\n/, '').replace(/\n$/, '');
  const frontmatter: Record<string, unknown> = {};
  for (const line of headerText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) throw new Error(`Frontmatter 行格式无效：${line}`);
    const key = trimmed.slice(0, colon).trim();
    const rawValue = trimmed.slice(colon + 1).trim();
    if (!rawValue) {
      frontmatter[key] = '';
      continue;
    }
    try {
      frontmatter[key] = JSON.parse(rawValue);
    } catch {
      frontmatter[key] = rawValue;
    }
  }
  return { frontmatter, body };
}
