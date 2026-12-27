import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { windowsProtectedFiles } from './windowsProtectedFiles.js';

// 与 Windows 目录保护沿用同一生产依赖。
function loadLibc() {
  const dsh = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'));
  const local = createRequire(dsh.resolve('@deepseek-ai/dsh-fs-local/package.json'));
  const ffi = local('koffi');
  const libc = ffi.load(null);
  // Darwin 的 unlinkat 没有“仅当 inode 相同”条件。只在本批新建的隔离目录上，
  // 先由内核禁止换入新项，再核对实体并删除。目录外移的文件不会被跟随删除。
  const init = libc.func('void *acl_init(int)');
  const free = libc.func('int acl_free(void *)');
  const add = libc.func('int acl_create_entry(_Inout_ void **, _Out_ void **)');
  const tag = libc.func('int acl_set_tag_type(void *, int)');
  const permissions = libc.func('int acl_set_permset_mask_np(void *, uint64_t)');
  const setPrincipal = libc.func('int acl_set_qualifier(void *, const void *)');
  const getPrincipal = libc.func('void *acl_get_qualifier(void *)');
  const getEntry = libc.func('int acl_get_entry(void *, int, _Out_ void **)');
  const getAcl = libc.func('void *acl_get_fd(int)');
  const setAcl = libc.func('int acl_set_fd(int, void *)');
  const newSecurity = libc.func('void *filesec_init(void)');
  const freeSecurity = libc.func('void filesec_free(void *)');
  const setMode = libc.func('int filesec_set_property(void *, int, const uint16_t *)');
  const setList = libc.func('int filesec_set_property(void *, int, void **)');
  const mkdir = libc.func('int mkdirx_np(const char *, void *)');
  const pathconf = libc.func('long pathconf(const char *, int)');
  const everyone = Buffer.from('abcdefabcdefabcdefabcdef0000000c', 'hex');
  const marker = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');
  return {
    supported: (dir: string) => pathconf(dir, 13) === 1 && process.getuid?.() !== 0, // _PC_EXTENDED_SECURITY_NP
    // 创建时写入一次性标记，拒绝项不授予任何权限。避免仅靠 mkdtemp 返回后的首次 stat 认领目录。
    create(dir: string, id: string) {
      const acl = [init(1)];
      const entry = [null];
      const sec = newSecurity();
      try {
        // ACL_EXTENDED_DENY、ACL_ADD_FILE | ACL_ADD_SUBDIRECTORY、FILESEC_MODE、FILESEC_ACL。
        if (!acl[0] || !sec || add(acl, entry) || tag(entry[0], 2) || permissions(entry[0], 0x24) ||
            setPrincipal(entry[0], marker(id)) || setMode(sec, 4, [0o700]) || setList(sec, 5, acl) || mkdir(dir, sec)) {
          throw new Error('不能创建受保护的隔离目录');
        }
      } finally {
        if (sec) freeSecurity(sec);
        if (acl[0]) free(acl[0]);
      }
    },
    verifyDirectory(fd: number, id: string, seal: boolean) {
      const acl = getAcl(fd);
      const entry = [null];
      try {
        const guid = acl && !getEntry(acl, 0, entry) && getPrincipal(entry[0]);
        if (!guid) throw new Error('无法确认隔离目录身份');
        try {
          if (!marker(id).equals(Buffer.from(ffi.decode(guid, 'uint8_t', 16)))) throw new Error('隔离目录已换主');
        } finally {
          free(guid);
        }
        // 仅替换本批首条拒绝项的主体，保留继承项。允许移出及清理，禁止替换、交换和新建。
        if (!seal) return;
        if (tag(entry[0], 2) || permissions(entry[0], 0x24) || setPrincipal(entry[0], everyone) || setAcl(fd, acl)) {
          throw new Error('无法禁止向隔离目录另存');
        }
        const stat = fs.fstatSync(fd, { bigint: true });
        try {
          fs.accessSync('/.vol/' + stat.dev + '/' + stat.ino, fs.constants.W_OK);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EACCES') return;
          throw error;
        }
        throw new Error('隔离目录仍可写入');
      } finally {
        if (acl) free(acl);
      }
    },
    unlinkat: libc.func('int unlinkat(int, const char *, int)') as (dir: number, name: string, flags: number) => number,
    errno: () => Number(ffi.errno())
  };
}
let libc: ReturnType<typeof loadLibc> | undefined;

export const syncFileCleanup = {
  /** Windows 固定目录已加载全部绑定。Mac 必须在建临时件、发布或移走原件之前确认依赖。 */
  prepare(dir: string) {
    if (process.platform !== 'darwin') return;
    try {
      libc ??= loadLibc();
      if (!libc.supported(dir)) throw new Error('卷不支持隔离目录权限');
      // 卷宣称支持不代表当前目录能设置规则。只在本次新建的空目录实测，失败时不动正式件。
      const id = randomUUID();
      const probe = syncFileCleanup.isolate(dir, id);
      try {
        const fd = fs.openSync(probe.dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        try {
          libc.verifyDirectory(fd, id, true);
        } finally {
          fs.closeSync(fd);
        }
      } finally {
        const stat = fs.lstatSync(probe.dir, { bigint: true });
        if (stat.dev !== probe.created.dev || stat.ino !== probe.created.ino) throw new Error('临时目录已变化');
        fs.rmdirSync(probe.dir);
      }
    } catch (cause) {
      throw Object.assign(new Error('无法启用原生文件清理保护，请检查本机程序依赖并选用支持访问控制的本机目录后重试', { cause }), {
        statusCode: 503, code: 'SYNC_CLEANUP_UNAVAILABLE'
      });
    }
  },
  isolate(parent: string, id: string) {
    const prefix = path.join(parent, '.cleanup-');
    if (process.platform !== 'darwin') {
      const dir = fs.mkdtempSync(prefix);
      return { dir, created: fs.lstatSync(dir, { bigint: true }) };
    }
    const api = libc ??= loadLibc();
    const dir = prefix + randomUUID();
    api.create(dir, id);
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      api.verifyDirectory(fd, id, false);
      return { dir, created: fs.fstatSync(fd, { bigint: true }) };
    } finally {
      fs.closeSync(fd);
    }
  },
  /** 只用于固定隔离目录内的直接子项。Mac 上拒绝删除仍有读写者的文件。 */
  unlinkSync(claimed: string, single: boolean, sameEntity: () => void, verify: () => void) {
    if (process.platform === 'win32') return windowsProtectedFiles.disposeFile(claimed, verify);
    if (process.platform !== 'darwin') {
      verify();
      return fs.unlinkSync(claimed);
    }
    const api = libc ??= loadLibc();
    const parent = fs.openSync(path.dirname(claimed), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      // AT_SYMLINK_NOFOLLOW_ANY | AT_RESOLVE_BENEATH | AT_NODELETEBUSY，另对独占原件要求 AT_UNIQUE。
      const flags = 0x0800 | 0x2000 | 0x4000 | (single ? 0x8000 : 0);
      api.verifyDirectory(parent, path.basename(claimed, '.tmp'), true);
      sameEntity();
      if (api.unlinkat(parent, path.basename(claimed), flags) !== 0) {
        const errno = api.errno();
        throw new Error(errno === 16 ? '文件仍被打开，请关闭编辑器后核对' : '受保护的文件清理未完成，系统错误 ' + errno);
      }
    } finally {
      fs.closeSync(parent);
    }
  }
};

/** 已经从正式名打开的编辑器可能在移入隔离后才写回。保留原实体至系统调用之后，
 * 再从同一句柄核读。写成并关闭的编辑稿即使已失去目录项，也要先排他落盘再报告。 */
export function retireSyncFile(
  claimed: string, version: string, identify: (stat: fs.BigIntStats) => string,
  matchesBytes: (bytes: Buffer) => boolean, recoveryPath: () => string, alias?: string
) {
  // O_EVTONLY 在 Darwin 上不计入 AT_NODELETEBUSY 的读写者，但可读回移除后的实体。
  const fd = fs.openSync(claimed, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (process.platform === 'darwin' ? 0x8000 : 0));
  try {
    const read = () => {
      const before = fs.fstatSync(fd, { bigint: true });
      const bytes = Buffer.alloc(Number(before.size));
      let i = 0;
      while (i < bytes.length) {
        const n = fs.readSync(fd, bytes, i, bytes.length - i, i);
        if (!n) break;
        i += n;
      }
      const after = fs.fstatSync(fd, { bigint: true });
      return { bytes: bytes.subarray(0, i), after, stable: i === bytes.length && identify(before) === identify(after) };
    };
    const check = () => {
      const { bytes, after, stable } = read();
      const name = fs.lstatSync(claimed, { bigint: true });
      if (!stable || !name.isFile() || identify(after) !== version || identify(name) !== version || !matchesBytes(bytes)) {
        throw new Error('隔离件在清理时已变化');
      }
      if (alias) {
        const published = fs.lstatSync(alias, { bigint: true });
        if (!published.isFile() || identify(published) !== version || after.nlink !== 2n) throw new Error('发布链接已变化');
      } else if (after.nlink !== 1n) throw new Error('隔离件尚有其他链接');
    };
    check();
    const sameEntity = () => {
      const held = fs.fstatSync(fd, { bigint: true });
      const name = fs.lstatSync(claimed, { bigint: true });
      if (!name.isFile() || held.dev !== name.dev || held.ino !== name.ino) throw new Error('隔离件已被接手');
    };
    syncFileCleanup.unlinkSync(claimed, !alias, sameEntity, check);
    if (process.platform === 'win32') return; // 已在拒绝共享写入和删除的同一文件句柄上核实并标记。
    const result = read();
    if (!result.stable || identify(result.after) !== version || !matchesBytes(result.bytes)) {
      // 已封闭的隔离目录不再接收新项。改稿排他写回同一固定父目录下的独立恢复名。
      const copy = fs.openSync(recoveryPath(), 'wx', 0o600);
      try {
        fs.writeFileSync(copy, result.bytes);
        fs.fsyncSync(copy);
      } finally {
        fs.closeSync(copy);
      }
      throw new Error('清理期间有另存的编辑，已保留修改稿');
    }
    if (result.after.nlink !== (alias ? 1n : 0n)) throw new Error('隔离件链接状态已改变');
  } finally {
    fs.closeSync(fd);
  }
}
