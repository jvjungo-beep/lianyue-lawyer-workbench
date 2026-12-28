import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  checkRuleMark,
  rehearsalScenarios,
  type RehearsalList,
  type RehearsalRecord,
} from '@litigation/shared';
import { strFromU8, unzipSync } from 'fflate';
import { WORKSPACE_ROOT } from '../../config.js';
import {
  assertSafeLocalSqliteRoot,
  isIgnoredSyncNoiseFile,
  normalizeSyncPathNFC,
} from '../../nutstoreGuard.js';
import { lendingRuleSchema } from './lendingRulePlan.js';

const STORE_DIRECTORY_PARTS = ['.letter-drafts', 'lending-rehearsal-v1'] as const;
const STORE_FORMAT = 'lending-rehearsal-v1';
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const RECORD_FILE = new RegExp(`^(${UUID_V4.source.slice(1, -1)})\\.json$`);
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const MAX_WORD_BYTES = 20 * 1024 * 1024;
const MAX_ENVELOPE_BYTES = MAX_RECORD_BYTES + Math.ceil(MAX_WORD_BYTES * 4 / 3) + 4096;
const MAX_EXPANDED_WORD_BYTES = 64 * 1024 * 1024;

const uuid = z.string().regex(UUID_V4);
const boundedText = z.string().max(20_000);
const shortText = z.string().max(2_000);
const safeInteger = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const nonNegativeInteger = safeInteger.min(0);
const version = z.string().min(1).max(256).refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));

const previewSchema = z.object({
  calculation: z.object({
    principalFen: nonNegativeInteger,
    interestFen: nonNegativeInteger,
    differenceFen: safeInteger,
    matured: z.boolean(),
    overdueDays: nonNegativeInteger,
    rateLabel: shortText,
    notes: z.array(shortText).max(128),
    rows: z.array(z.object({
      tranche: nonNegativeInteger,
      start: shortText,
      end: shortText,
      days: nonNegativeInteger,
      baseFen: nonNegativeInteger,
      rateLabel: shortText,
      amountFen: nonNegativeInteger,
    }).strict()).max(512),
  }).strict().nullable(),
  items: z.array(z.object({
    label: shortText,
    amountFen: safeInteger.nullable(),
    included: z.boolean(),
    reason: boundedText,
  }).strict()).max(512),
  totalFen: safeInteger.nullable(),
  issues: z.array(z.object({
    message: boundedText,
    slots: z.array(shortText).max(256),
  }).strict()).max(512),
  claims: z.array(boundedText).max(512),
  summary: boundedText,
  agency: z.array(boundedText).max(512),
  evidence: z.array(boundedText).max(512),
}).strict();

const inputSchema = z.object({
  rules: lendingRuleSchema,
  scenario: z.enum(rehearsalScenarios),
  decision: z.object({
    candidateId: z.enum(['receipt', 'manual']),
    revision: z.enum(['r1', 'r2']),
  }).strict().optional(),
}).strict();

const recordSchema = z.object({
  id: uuid,
  parent: uuid.nullable(),
  created: z.string().datetime({ offset: true }),
  status: z.enum(['generated', 'blocked', 'failed']),
  input: inputSchema,
  review: z.object({
    elements: z.array(z.object({
      rowId: shortText,
      label: boundedText,
      slots: z.array(shortText).max(256),
      candidates: z.array(z.object({
        id: shortText,
        value: boundedText,
        origin: z.enum(['fact', 'roster', 'manual', 'choice']),
        revision: version,
        verified: z.boolean(),
        source: boundedText,
        page: z.number().int().positive().max(1_000_000).optional(),
        quote: boundedText.optional(),
      }).strict()).max(512),
      selected: shortText.nullable(),
    }).strict()).max(512),
    issues: z.array(z.object({
      code: shortText,
      rowId: shortText,
      slots: z.array(shortText).max(256),
      message: boundedText,
    }).strict()).max(512),
    preview: previewSchema,
  }).strict(),
  versions: z.object({
    template: version,
    schema: version,
    mapping: version,
    rules: version,
    renderer: version,
    dependencies: version,
  }).strict(),
  result: z.object({
    sha256: z.string().regex(SHA256),
    visibleSha256: z.string().regex(SHA256),
  }).strict().nullable(),
}).strict();

const envelopeSchema = z.object({
  format: z.literal(STORE_FORMAT),
  record: recordSchema,
  recordSha256: z.string().regex(SHA256),
  attachment: z.string().max(Math.ceil(MAX_WORD_BYTES * 4 / 3) + 4).nullable(),
}).strict();

type DirectoryIdentity = {
  original: string;
  real: string;
  dev: number;
  ino: number;
};

type StoredValue = { record: RehearsalRecord; bytes: Buffer | null };

function statusError(message: string, statusCode?: number): Error & { statusCode?: number } {
  return Object.assign(new Error(message), statusCode === undefined ? {} : { statusCode });
}

function unavailable(): Error {
  return statusError('本机虚拟演练记录目录不可用');
}

function corrupt(): Error {
  return statusError('虚拟演练记录损坏或附件校验失败');
}

function notFound(): Error & { statusCode: number } {
  return statusError('找不到该虚拟演练记录', 404) as Error & { statusCode: number };
}

function conflict(): Error & { statusCode: number } {
  return statusError('该虚拟演练操作编号已存在，拒绝覆盖', 409) as Error & { statusCode: number };
}

function invalidId(): Error & { statusCode: number } {
  return statusError('虚拟演练操作编号无效', 400) as Error & { statusCode: number };
}

function hash(payload: Buffer | string | Uint8Array): string {
  return createHash('sha256').update(payload).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  throw corrupt();
}

export function documentHashes(bytes: Buffer): { sha256: string; visibleSha256: string } {
  if (!bytes.length || bytes.length > MAX_WORD_BYTES) throw corrupt();
  let expanded = 0;
  let entries = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (entry) => {
        if (!entry.name.startsWith('word/')) return false;
        entries += 1;
        expanded += entry.originalSize;
        if (entries > 1024 || entry.originalSize > MAX_EXPANDED_WORD_BYTES || expanded > MAX_EXPANDED_WORD_BYTES) {
          throw corrupt();
        }
        return true;
      },
    });
  } catch {
    throw corrupt();
  }
  if (!files['word/document.xml'] || !files['word/styles.xml']) throw corrupt();
  try {
    checkRuleMark(strFromU8(files['word/document.xml']));
  } catch {
    throw corrupt();
  }
  const visible = createHash('sha256');
  for (const name of Object.keys(files).filter((name) => name.startsWith('word/')).sort()) {
    visible.update(JSON.stringify([name, hash(files[name])]));
  }
  return { sha256: hash(bytes), visibleSha256: visible.digest('hex') };
}

function validateRecordPair(recordValue: unknown, bytesValue: unknown): StoredValue {
  const parsed = recordSchema.safeParse(recordValue);
  if (!parsed.success) throw corrupt();
  const record = parsed.data as RehearsalRecord;
  if (record.parent === record.id) throw corrupt();
  const bytes = bytesValue === null ? null : Buffer.isBuffer(bytesValue) ? Buffer.from(bytesValue) : null;
  if (bytesValue !== null && bytes === null) throw corrupt();
  if (record.status === 'generated') {
    if (!record.result || !bytes) throw corrupt();
    const actual = documentHashes(bytes);
    if (actual.sha256 !== record.result.sha256 || actual.visibleSha256 !== record.result.visibleSha256) throw corrupt();
  } else if (record.result !== null || bytes !== null) {
    throw corrupt();
  }
  return { record, bytes };
}

function pathWithin(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function equalPath(left: string, right: string): boolean {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function privateDirectoryStat(stat: fs.Stats): boolean {
  if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  if (process.platform === 'win32') return true;
  return (stat.mode & 0o077) === 0 && (stat.mode & 0o500) === 0o500;
}

function fsyncDirectoryBestEffort(directory: string): void {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(descriptor);
  } catch {
    // 部分文件系统不支持目录 fsync；文件本身已经 fsync，仍保持排他发布语义。
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function publishImmutable(directory: string, fileName: string, payload: Buffer): void {
  const target = path.join(directory, fileName);
  const temporary = path.join(directory, `.${fileName}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  let linked = false;
  try {
    descriptor = fs.openSync(
      temporary,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    fs.writeFileSync(descriptor, payload);
    fs.fsyncSync(descriptor);
    const staged = fs.fstatSync(descriptor);
    if (!staged.isFile() || (process.platform !== 'win32' && (staged.mode & 0o777) !== 0o600)) throw unavailable();
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.linkSync(temporary, target);
    linked = true;
    try { fs.unlinkSync(temporary); } catch { /* 后续读回会用 nlink 拒绝未完成隔离的发布。 */ }
    fsyncDirectoryBestEffort(directory);
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* 已进入失败分支。 */ }
    }
    if (!linked) {
      try { fs.unlinkSync(temporary); } catch { /* 临时文件不存在或目录已不可用。 */ }
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || (error as { statusCode?: number }).statusCode === 409) {
      throw conflict();
    }
    throw unavailable();
  }
}

/**
 * 第一步虚拟演练的本机不可变记录库。root 必须是已存在的 caseStorageRoot；
 * 不接收案件路径，也不会回退到仓库、同步目录或其他位置。
 */
export function rehearsalStore(root: string) {
  let originalRoot: string;
  let realRoot: string;
  let rootIdentity: { dev: number; ino: number };
  const observedDirectories = new Map<number, { dev: number; ino: number; real: string }>();
  const workspaceRoots = [normalizeSyncPathNFC(WORKSPACE_ROOT)];
  try {
    try { workspaceRoots.push(normalizeSyncPathNFC(fs.realpathSync.native(WORKSPACE_ROOT))); } catch { /* 源码或绿色包根按词法路径校验。 */ }
    originalRoot = normalizeSyncPathNFC(root);
    const rootStat = fs.lstatSync(originalRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw unavailable();
    realRoot = normalizeSyncPathNFC(fs.realpathSync.native(originalRoot));
    rootIdentity = { dev: rootStat.dev, ino: rootStat.ino };
    for (const candidate of [originalRoot, realRoot]) assertSafeLocalSqliteRoot(candidate);
    for (const workspace of workspaceRoots) {
      if (pathWithin(workspace, originalRoot) || pathWithin(workspace, realRoot)) throw unavailable();
    }
  } catch {
    throw unavailable();
  }

  function assertLocationSafe(original: string, real: string): void {
    try {
      assertSafeLocalSqliteRoot(original);
      assertSafeLocalSqliteRoot(real);
      if (!pathWithin(realRoot, real)) throw unavailable();
      for (const workspace of workspaceRoots) {
        if (pathWithin(workspace, original) || pathWithin(workspace, real)) throw unavailable();
      }
    } catch {
      throw unavailable();
    }
  }

  function assertRootUnchanged(): void {
    try {
      const current = fs.lstatSync(originalRoot);
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== rootIdentity.dev || current.ino !== rootIdentity.ino) {
        throw unavailable();
      }
      const currentReal = normalizeSyncPathNFC(fs.realpathSync.native(originalRoot));
      if (!equalPath(currentReal, realRoot)) throw unavailable();
      assertLocationSafe(originalRoot, currentReal);
    } catch {
      throw unavailable();
    }
  }

  function directory(create: boolean): DirectoryIdentity | null {
    try {
      assertRootUnchanged();
      let original = originalRoot;
      let real = realRoot;
      let identity: DirectoryIdentity | null = null;
      for (let index = 0; index < STORE_DIRECTORY_PARTS.length; index += 1) {
        const nextOriginal = path.join(original, STORE_DIRECTORY_PARTS[index]);
        assertLocationSafe(nextOriginal, path.join(real, STORE_DIRECTORY_PARTS[index]));
        let stat = lstatIfPresent(nextOriginal);
        if (!stat) {
          if (observedDirectories.has(index)) throw unavailable();
          if (!create) {
            assertRootUnchanged();
            return null;
          }
          let created = false;
          try {
            fs.mkdirSync(nextOriginal, { mode: 0o700 });
            created = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw unavailable();
          }
          if (created && process.platform !== 'win32') fs.chmodSync(nextOriginal, 0o700);
          stat = fs.lstatSync(nextOriginal);
        }
        if (!privateDirectoryStat(stat)) throw unavailable();
        const nextReal = normalizeSyncPathNFC(fs.realpathSync.native(nextOriginal));
        const expectedReal = normalizeSyncPathNFC(path.join(real, STORE_DIRECTORY_PARTS[index]));
        if (!equalPath(nextReal, expectedReal)) throw unavailable();
        assertLocationSafe(nextOriginal, nextReal);
        const observed = observedDirectories.get(index);
        if (observed && (observed.dev !== stat.dev || observed.ino !== stat.ino || !equalPath(observed.real, nextReal))) {
          throw unavailable();
        }
        observedDirectories.set(index, { dev: stat.dev, ino: stat.ino, real: nextReal });
        identity = { original: nextOriginal, real: nextReal, dev: stat.dev, ino: stat.ino };
        original = nextOriginal;
        real = nextReal;
      }
      assertRootUnchanged();
      return identity;
    } catch {
      throw unavailable();
    }
  }

  function assertDirectoryUnchanged(identity: DirectoryIdentity): void {
    assertRootUnchanged();
    try {
      const stat = fs.lstatSync(identity.original);
      if (!privateDirectoryStat(stat) || stat.dev !== identity.dev || stat.ino !== identity.ino) throw unavailable();
      const real = normalizeSyncPathNFC(fs.realpathSync.native(identity.original));
      if (!equalPath(real, identity.real)) throw unavailable();
      assertLocationSafe(identity.original, real);
    } catch {
      throw unavailable();
    }
  }

  function readStored(identity: DirectoryIdentity, id: string, missingIsNotFound: boolean): StoredValue {
    assertDirectoryUnchanged(identity);
    const target = path.join(identity.real, `${id}.json`);
    let descriptor: number | undefined;
    let before: fs.Stats;
    let payload: Buffer;
    try {
      const named = fs.lstatSync(target);
      if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1) throw corrupt();
      descriptor = fs.openSync(
        target,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
      );
      before = fs.fstatSync(descriptor);
      if (!before.isFile() || before.nlink !== 1 || before.dev !== named.dev || before.ino !== named.ino ||
          before.size <= 0 || before.size > MAX_ENVELOPE_BYTES ||
          (process.platform !== 'win32' && (before.mode & 0o777) !== 0o600)) throw corrupt();
      payload = fs.readFileSync(descriptor);
      const after = fs.fstatSync(descriptor);
      if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
        throw corrupt();
      }
      fs.closeSync(descriptor);
      descriptor = undefined;
      const current = fs.lstatSync(target);
      if (!current.isFile() || current.isSymbolicLink() || current.dev !== before.dev || current.ino !== before.ino) throw corrupt();
    } catch (error) {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor); } catch { /* 已进入失败分支。 */ }
      }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && missingIsNotFound) throw notFound();
      if (error instanceof Error && error.message === unavailable().message) throw error;
      throw corrupt();
    }
    assertDirectoryUnchanged(identity);
    let envelope: z.infer<typeof envelopeSchema>;
    try {
      envelope = envelopeSchema.parse(JSON.parse(payload.toString('utf8')));
    } catch {
      throw corrupt();
    }
    if (envelope.record.id !== id || hash(canonicalJson(envelope.record)) !== envelope.recordSha256) throw corrupt();
    let bytes: Buffer | null = null;
    if (envelope.attachment !== null) {
      bytes = Buffer.from(envelope.attachment, 'base64');
      if (bytes.toString('base64') !== envelope.attachment) throw corrupt();
    }
    const value = validateRecordPair(envelope.record, bytes);
    try {
      const current = fs.lstatSync(target);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 ||
          current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size) throw corrupt();
    } catch {
      throw corrupt();
    }
    assertDirectoryUnchanged(identity);
    return value;
  }

  return {
    list(): RehearsalList {
      const identity = directory(false);
      if (!identity) return { items: [], unavailable: 0 };
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(identity.real, { withFileTypes: true });
      } catch {
        throw unavailable();
      }
      const items: RehearsalList['items'] = [];
      let unavailableCount = 0;
      for (const entry of entries) {
        if (isIgnoredSyncNoiseFile(entry.name)) continue;
        const match = RECORD_FILE.exec(entry.name);
        if (!match) {
          unavailableCount += 1;
          continue;
        }
        if (!entry.isFile() || entry.isSymbolicLink()) {
          unavailableCount += 1;
          continue;
        }
        try {
          const { record } = readStored(identity, match[1], false);
          items.push({
            id: record.id,
            parent: record.parent,
            created: record.created,
            status: record.status,
            cutoff: record.input.rules.cutoff,
            scenario: record.input.scenario,
            totalFen: record.review.preview.totalFen,
          });
        } catch (error) {
          if (error instanceof Error && error.message === unavailable().message) throw error;
          unavailableCount += 1;
        }
      }
      assertDirectoryUnchanged(identity);
      items.sort((left, right) => Date.parse(right.created) - Date.parse(left.created) || right.id.localeCompare(left.id));
      return { items, unavailable: unavailableCount };
    },

    read(id: string): StoredValue {
      if (!UUID_V4.test(id)) throw invalidId();
      const identity = directory(false);
      if (!identity) throw notFound();
      return readStored(identity, id, true);
    },

    save(recordValue: RehearsalRecord, bytesValue: Buffer | null): StoredValue {
      const value = validateRecordPair(recordValue, bytesValue);
      const recordJson = canonicalJson(value.record);
      if (Buffer.byteLength(recordJson) > MAX_RECORD_BYTES) throw corrupt();
      const envelope = {
        format: STORE_FORMAT,
        record: value.record,
        recordSha256: hash(recordJson),
        attachment: value.bytes?.toString('base64') ?? null,
      };
      const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
      if (payload.length > MAX_ENVELOPE_BYTES) throw corrupt();
      const identity = directory(true)!;
      assertDirectoryUnchanged(identity);
      publishImmutable(identity.real, `${value.record.id}.json`, payload);
      assertDirectoryUnchanged(identity);
      return readStored(identity, value.record.id, false);
    },
  };
}
