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
def matches(name, version):
    entry = os.stat(name, dir_fd=3, follow_symlinks=False)
    return stat.S_ISREG(entry.st_mode) and version == '%d:%d:%d:%d' % (entry.st_dev, entry.st_ino, entry.st_size, entry.st_mtime_ns)
lib = ctypes.CDLL(None, use_errno=True)
swap = lib.renameatx_np if sys.platform == 'darwin' else lib.renameat2
if not matches(sys.argv[3], sys.argv[1]) or not matches(sys.argv[4], sys.argv[2]):
    sys.exit(73)
if swap(3, os.fsencode(sys.argv[3]), 3, os.fsencode(sys.argv[4]), 2):
    raise OSError(ctypes.get_errno(), 'atomic exchange failed')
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
    childProcess.execFileSync(python.file, [
      ...python.prefixArgs, '-IS', '-c', swapScript, fresh, previous, path.basename(tmp), path.basename(file)
    ], { stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000 });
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
  const windows = process.platform === 'win32';
  const old = windows ? path.join(path.dirname(file), `.profile-${randomUUID()}.tmp`) : tmp;
  if (windows && fs.lstatSync(old, { throwIfNoEntry: false })) changed();
  try {
    if (windows) windowsProtectedFiles.replace(file, tmp, old);
    else exchangePosix(tmp, file, fresh, previous);
    return { old };
  } catch (cause) {
    if (!windows) {
      if (owned(tmp, fresh)) throw cause;
      return { old, failure: cause };
    }
    const failure = Object.assign(new Error('无法替换案件资料，请核对本机 NTFS 目录和文件占用情况', { cause }), {
      statusCode: 503, code: 'CASE_PROFILE_EXCHANGE_FAILED'
    });
    if (!fs.lstatSync(old, { throwIfNoEntry: false })) {
      if (!owned(tmp, fresh)) changed('替换结果不明，请核对原案资料及隐藏备份');
      throw failure;
    }
    if (owned(file, fresh)) return { old, failure };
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
    const legacy = legacyProfilePath(root);
    const publish = (legacyDir?: string) => {
      const undo: Array<() => void> = [];
      const cleanup: Array<() => void> = [];
      const backups: Array<() => boolean> = [];
      let committed = false;
      function stage(file: string, output: Buffer, validate: () => void) {
        const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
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
          cleanup.push(() => { if (owned(tmp, fresh)) discardVerifiedSyncFile(tmp, fresh, written); });
        }
        validate();
        if (!owned(tmp, fresh)) changed();
        return { tmp, fresh };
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
        const { tmp, fresh } = stage(file, output, validate);
        if (previous) {
          const { old, failure } = exchange(tmp, file, fresh, previous);
          const stat = fs.lstatSync(old, { bigint: true, throwIfNoEntry: false });
          // 备份名首次出现时也可能已经换主。只能认领交换前已核实的文件实体。
          const displaced = stat?.isFile() && previous.startsWith(`${stat.dev}:${stat.ino}:`) ? identity(stat) : undefined;
          undo.push(() => {
            const ours = () => {
              if (!owned(file, fresh) || !fs.readFileSync(file).equals(output)) changed();
            };
            ours();
            const trusted = displaced && owned(old, displaced);
            // 名下文件来历不明或已被接手，只用写前核过的原文补偿，不移动、不清理接手件。
            const source = trusted ? { tmp: old, fresh: displaced } : stage(file, before, ours);
            const restored = exchange(source.tmp, file, source.fresh, fresh);
            if (!owned(restored.old, fresh)) {
              // 撤回瞬间原文件又被编辑，只能换回同一实体，不能把不明备份写入正式档。
              const incoming = fs.lstatSync(restored.old, { bigint: true, throwIfNoEntry: false });
              if (incoming?.isFile() && fresh.startsWith(`${incoming.dev}:${incoming.ino}:`) && owned(file, source.fresh)) {
                exchange(restored.old, file, identity(incoming), source.fresh);
              }
              changed();
            }
            if (restored.old !== tmp) cleanup.push(() => discardVerifiedSyncFile(restored.old, fresh, output));
            if (!trusted || restored.failure || !owned(file, source.fresh)) changed();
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
          undo.push(() => discardVerifiedSyncFile(file, fresh, output));
        }
        versions[kind] = profileFileVersion(file);
        if (!owned(file, fresh)) changed();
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
