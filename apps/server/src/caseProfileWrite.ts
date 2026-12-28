import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';
import { profileFileVersion, type verifyCaseDirectory } from './caseDirectoryGuard.js';
import { legacyProfilePath, portableMetadataPath, portableProfileForWrite } from './casePortableMetadata.js';
import { caseSummaryFields, formatCaseSummary } from './caseSummary.js';
import { discardVerifiedSyncFile, syncFileIdentity as identity, withVerifiedSyncDirectory } from './nutstoreGuard.js';
import { resolvePythonCommand } from './pythonRuntime.js';
import { syncFileCleanup } from './syncFileCleanup.js';
import { windowsProtectedFiles } from './windowsProtectedFiles.js';

type Checked = ReturnType<typeof verifyCaseDirectory>;
type Kind = keyof Checked['fileVersions'];

function changed(reason = '保存时案件资料已变更，请重新核对'): never {
  throw Object.assign(new Error(reason), { statusCode: 409, code: 'CASE_PROFILE_CONFLICT' });
}

function owned(file: string, id: string) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return !!stat?.isFile() && identity(stat) === id;
}

// Node 的 rename 无条件覆盖目标，最后一次 lstat 和改名之间仍可能有别的写入。
// 用本机系统调用交换两项，保留真正被替换的版本供比较及补偿。两平台交换标志均为 2。
// 子进程只收到同一目录的描述符和两个文件名，不重新解析案卷路径。
const swapScript = `
import ctypes, os, stat, sys
def version(name):
    entry = os.stat(name, dir_fd=3, follow_symlinks=False)
    if not stat.S_ISREG(entry.st_mode) or not entry.st_ino:
        raise OSError('invalid exchange entry')
    return '%d:%d:%d:%d' % (entry.st_dev, entry.st_ino, entry.st_size, entry.st_mtime_ns)
def matches(name, expected):
    return version(name) == expected
lib = ctypes.CDLL(None, use_errno=True)
swap = lib.renameatx_np if sys.platform == 'darwin' else lib.renameat2
if not matches(sys.argv[3], sys.argv[1]) or not matches(sys.argv[4], sys.argv[2]):
    sys.exit(73)
if swap(3, os.fsencode(sys.argv[3]), 3, os.fsencode(sys.argv[4]), 2):
    raise OSError(ctypes.get_errno(), 'atomic exchange failed')
print(version(sys.argv[3]), version(sys.argv[4]))
`;
function exchangePosix(tmp: string, file: string, fresh: string, previous: string) {
  let python;
  try { python = resolvePythonCommand(); }
  catch (cause) {
    throw Object.assign(new Error('条件保存需要本机 Python 3，请检查解释器配置后重试', { cause }), {
      statusCode: 503, code: 'CASE_PROFILE_PYTHON_UNAVAILABLE'
    });
  }
  const fd = fs.openSync(path.dirname(file), fs.constants.O_DIRECTORY | fs.constants.O_RDONLY);
  try {
    const result = childProcess.execFileSync(python.file, [
      ...python.prefixArgs, '-IS', '-c', swapScript, fresh, previous, path.basename(tmp), path.basename(file)
    ], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000 });
    const [outgoing, incoming] = result.toString().trim().split(' ');
    if (!outgoing || !incoming) throw new Error('缺少交换回执');
    return { outgoing, incoming };
  } catch (cause) {
    if ((cause as { status?: number }).status === 73) changed();
    throw Object.assign(new Error('无法原子交换案件资料，请核对磁盘权限、文件系统和本机 Python 环境后重试', { cause }), {
      statusCode: 503, code: 'CASE_PROFILE_EXCHANGE_FAILED'
    });
  } finally {
    fs.closeSync(fd);
  }
}

// POSIX 原位交换，Windows 将实际被替换的文件保留在另一个隐藏名下。
// 两者都可能在系统调用完成后才报错，交由同一撤回逻辑处理。
function exchange(tmp: string, file: string, fresh: string, previous: string) {
  // 全程持有原来的两个实体。若只核对交换后的名字，回执前另存的正式稿会被误作换入稿，
  // 隐藏名的接手件也可能被误作换出稿。无法证明变更在交换之前发生时，禁止据此覆盖。
  const open = (name: string) => fs.openSync(name, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  const staged = open(tmp);
  try {
    const official = open(file);
    try {
      const stat = (fd: number) => fs.fstatSync(fd, { bigint: true });
      if (identity(stat(staged)) !== fresh || identity(stat(official)) !== previous) changed();
      const result = replacePair(tmp, file, fresh, previous);
      const { old, receipt } = result;
      if (!receipt) return result;
      const left = fs.lstatSync(old, { bigint: true, throwIfNoEntry: false });
      const right = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!left?.isFile() || !right?.isFile() || identity(left) !== receipt.outgoing || identity(right) !== receipt.incoming) {
        return { ...result, receipt: undefined };
      }
      // 两个名字和对应的回执都需吻合。额外以旧句柄的变更顺序排除交换后换主，
      // 时间相同、粗粒度卷或两边同时换主都不能据此认领。
      const earlier = (fd: number) => {
        const held = stat(fd);
        return held.ctimeNs < left.ctimeNs && held.ctimeNs < right.ctimeNs;
      };
      if ((receipt.outgoing !== previous && (receipt.incoming !== fresh || !earlier(official))) ||
          (receipt.incoming !== fresh && (receipt.outgoing !== previous || !earlier(staged)))) {
        return { ...result, receipt: undefined };
      }
      return result;
    } finally {
      fs.closeSync(official);
    }
  } finally {
    fs.closeSync(staged);
  }
}

function replacePair(tmp: string, file: string, fresh: string, previous: string) {
  const windows = process.platform === 'win32';
  const old = windows ? path.join(path.dirname(file), `.profile-${randomUUID()}.tmp`) : tmp;
  if (windows && fs.lstatSync(old, { throwIfNoEntry: false })) changed();
  try {
    if (!windows) return { old, receipt: exchangePosix(tmp, file, fresh, previous) };
    windowsProtectedFiles.replace(file, tmp, old);
    const outgoing = fs.lstatSync(old, { bigint: true });
    const incoming = fs.lstatSync(file, { bigint: true });
    if (!incoming.isFile() || !outgoing.isFile() || !outgoing.ino || !incoming.ino) throw new Error('替换文件身份不明');
    return { old, receipt: { outgoing: identity(outgoing), incoming: identity(incoming) } };
  } catch (cause) {
    if (!windows) {
      if (owned(tmp, fresh)) throw cause;
      return { old, failure: cause };
    }
    const failure = Object.assign(new Error('无法替换案件资料，请核对本机 NTFS 目录和文件占用情况', { cause }), {
      statusCode: 503, code: 'CASE_PROFILE_EXCHANGE_FAILED'
    });
    // 正式名已落成本次版本，即使备份在读取回执前被移走，也必须登记补偿动作。
    if (owned(file, fresh)) return { old, failure };
    if (!fs.lstatSync(old, { throwIfNoEntry: false })) {
      if (!owned(tmp, fresh)) changed('替换结果不明，请核对原案资料及隐藏备份');
      throw failure;
    }
    // ReplaceFileW 可能仅移出了旧件。只用排他链接补回确定的旧版，保留备份供核对。
    if (owned(old, previous) && !fs.lstatSync(file, { throwIfNoEntry: false })) {
      try { fs.linkSync(old, file); } catch { /* 可能已有并发新稿，禁止覆盖 */ }
    }
    changed('替换案件资料未完成，请核对原案文件及同目录隐藏备份 ' + path.basename(old));
  }
}

/** 同时保护旧档、可移植档和摘要。每次发布前后检查整批版本，提交失败按相反顺序补偿。 */
export function persistCheckedProfile(
  initial: Checked, profile: CaseProfile, legacyOnly: Partial<CaseProfile>,
  verify: () => Checked, save: () => void, commit: () => void
) {
  const versions = { ...initial.fileVersions };
  const check = () => {
    const current = verify();
    if (current.directoryToken !== initial.directoryToken ||
        current.fileVersions.legacy !== versions.legacy || current.fileVersions.portable !== versions.portable ||
        current.fileVersions.summary !== versions.summary) changed();
  };
  withVerifiedSyncDirectory(initial.rootReal, check, root => {
    syncFileCleanup.prepare(root);
    const legacy = legacyProfilePath(root);
    const publish = (legacyDir?: string) => {
      if (legacyDir) syncFileCleanup.prepare(legacyDir);
      const undo: Array<() => void> = [];
      const cleanup: Array<() => void> = [];
      const backups: Array<() => boolean> = [];
      let committed = false;
      function stage(file: string, output: Buffer, validate: () => void) {
        const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
        const publication: { retained?: string } = {};
        const fd = fs.openSync(tmp, 'wx', 0o600);
        let fresh: string;
        let synced = false;
        try {
          validate();
          fs.writeFileSync(fd, output);
          fs.fsyncSync(fd);
          synced = true;
        } finally {
          let open: fs.BigIntStats;
          try { open = fs.fstatSync(fd, { bigint: true }); }
          finally { fs.closeSync(fd); }
          fresh = identity(synced && process.platform === 'win32' ? windowsProtectedFiles.closedTemp(tmp, open, output) : open);
          // 目录复核或写入中断时只可能已写入前缀，不能按完整内容误判空临时件已换主。
          const written = output.subarray(0, Number(open.size));
          cleanup.push(() => { if (owned(tmp, fresh)) discardVerifiedSyncFile(tmp, fresh, written, publication.retained); });
        }
        validate();
        if (!owned(tmp, fresh)) changed();
        return { tmp, fresh, publication };
      }
      function write(kind: Kind, file: string, render: (before: string) => string) {
        check();
        const before = versions[kind] === undefined ? undefined : fs.readFileSync(file);
        const output = Buffer.from(render(before?.toString('utf8') ?? ''));
        const validate = () => {
          check();
          if (profileFileVersion(file) !== versions[kind]) changed();
        };
        validate();
        const previous = before && identity(fs.lstatSync(file, { bigint: true }));
        const { tmp, fresh, publication } = stage(file, output, validate);
        if (previous) {
          const { old, failure, receipt } = exchange(tmp, file, fresh, previous);
          const stat = fs.lstatSync(old, { bigint: true, throwIfNoEntry: false });
          // 只在原语返回时与实际移出件一致才认领并发正式稿。回执后换主不能据路径选主。
          const displaced = stat?.isFile() && (previous.startsWith(`${stat.dev}:${stat.ino}:`) ||
            (receipt?.incoming === fresh && receipt.outgoing === identity(stat))) ? identity(stat) : undefined;
          undo.push(() => {
            const ours = () => {
              if (!owned(file, fresh) || !fs.readFileSync(file).equals(output)) changed();
            };
            ours();
            const trusted = displaced && owned(old, displaced);
            // 正式稿在前向交换的最后时刻变化，应恢复真正移出的版本，不用更早的内存快照覆盖。
            const original = trusted && displaced !== previous ? fs.readFileSync(old) : before;
            if (trusted && !owned(old, displaced)) changed();
            const source = trusted ? { tmp: old, fresh: displaced } : stage(file, original, ours);
            const restored = exchange(source.tmp, file, source.fresh, fresh);
            const outgoing = restored.receipt?.outgoing;
            if (!owned(restored.old, fresh)) {
              // 补偿时也会遇到原子另存或原地编辑。只在本次实际移出的版本仍在时反向补偿。
              const incoming = fs.lstatSync(restored.old, { bigint: true, throwIfNoEntry: false });
              if (incoming?.isFile() && (fresh.startsWith(`${incoming.dev}:${incoming.ino}:`) ||
                  (restored.receipt?.incoming === source.fresh && identity(incoming) === outgoing)) && owned(file, source.fresh)) {
                exchange(restored.old, file, identity(incoming), source.fresh);
              }
              changed();
            }
            if (restored.old !== tmp) cleanup.push(() => discardVerifiedSyncFile(restored.old, fresh, output));
            if (!owned(file, source.fresh) || !fs.readFileSync(file).equals(original)) {
              // 核验备份与系统交换之间换主。回执后新来的正式稿不能被更早版本倒盖。
              const wrong = restored.receipt?.incoming;
              if (outgoing === fresh && wrong && wrong !== source.fresh && owned(file, wrong)) {
                const retry = stage(file, original, () => { if (!owned(file, wrong)) changed(); });
                const result = exchange(retry.tmp, file, retry.fresh, wrong);
                // 接手稿留在备份名。既不认领它也不安排清理。
                if (!owned(result.old, wrong) || !owned(file, retry.fresh) || !fs.readFileSync(file).equals(original)) changed();
              }
              changed();
            }
            if (!trusted || restored.failure) changed();
          });
          if (failure) throw failure;
          const intact = () => owned(old, previous) && fs.readFileSync(old).equals(before);
          if (previous !== displaced || !intact()) changed();
          backups.push(intact);
          cleanup.push(() => { if (committed) discardVerifiedSyncFile(old, previous, before); });
        } else {
          try { fs.linkSync(tmp, file); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') changed();
            throw error;
          }
          // 首写或补档时两个名字是本次建链的一对。先撤正式名，撤回成功后才按单链接清理临时名。
          publication.retained = file;
          undo.push(() => {
            discardVerifiedSyncFile(file, fresh, output, tmp);
            publication.retained = undefined;
          });
        }
        versions[kind] = profileFileVersion(file);
        if (!owned(file, fresh) || !fs.readFileSync(file).equals(output)) changed();
        check();
      }
      try {
        if (legacyDir) write('legacy', path.join(legacyDir, path.basename(legacy)),
          () => JSON.stringify({ ...profile, ...legacyOnly }, null, 2) + '\n');
        write('portable', portableMetadataPath(root), () => JSON.stringify(portableProfileForWrite(profile), null, 2) + '\n');
        write('summary', path.join(root, '_案件摘要.md'), previous => formatCaseSummary(previous, caseSummaryFields(profile)));
        save();
        check();
        // 移出旧件之前已打开的写句柄仍可能在后续文件发布期间修改它。
        if (!backups.every(intact => intact())) changed();
        commit();
        committed = true;
      } catch (error) {
        let incomplete = false;
        for (const restore of undo.reverse()) {
          try { restore(); } catch { incomplete = true; }
        }
        // 补偿不完整也要尝试核实冲突字段，不能因目录换主或文件不可读而漏掉恢复警告。
        const warning = '档案保存失败，无法确认全部撤回，请核对原案两份资料、摘要及隐藏备份后再保存';
        try {
          verify();
        } catch (conflict) {
          if (!incomplete) throw conflict;
          if (conflict instanceof Error && 'fields' in conflict) {
            conflict.message += '。' + warning;
            throw conflict;
          }
        }
        if (incomplete) changed(warning);
        throw error;
      } finally {
        let incomplete = false;
        for (const clean of cleanup) {
          try { clean(); } catch {
            incomplete = true;
            console.warn('[profile] 案件资料临时文件清理失败，请核对同目录隐藏备份和隔离文件');
          }
        }
        if (committed && incomplete) changed('案件资料已保存，但清理未完成，请核对同目录隐藏备份和隔离文件后重新加载');
      }
    };
    if (versions.legacy) withVerifiedSyncDirectory(path.dirname(legacy), check, publish);
    else publish();
  });
}
