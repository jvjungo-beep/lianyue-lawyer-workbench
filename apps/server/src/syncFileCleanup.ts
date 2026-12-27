import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { windowsProtectedFiles } from './windowsProtectedFiles.js';

// 与 Windows 目录保护沿用同一生产依赖。
function loadLibc() {
  const dsh = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'));
  const local = createRequire(dsh.resolve('@deepseek-ai/dsh-fs-local/package.json'));
  const ffi = local('koffi');
  const libc = ffi.load(null);
  return {
    unlinkat: libc.func('int unlinkat(int, const char *, int)') as (dir: number, name: string, flags: number) => number,
    errno: () => Number(ffi.errno())
  };
}
let libc: ReturnType<typeof loadLibc> | undefined;

export const syncFileCleanup = {
  /** Windows 固定目录已加载全部绑定。Mac 必须在建临时件、发布或移走原件之前确认依赖。 */
  prepare() {
    if (process.platform !== 'darwin') return;
    try {
      libc ??= loadLibc();
    } catch (cause) {
      throw Object.assign(new Error('无法启用原生文件清理保护，请检查本机程序依赖后重试', { cause }), {
        statusCode: 503, code: 'SYNC_CLEANUP_UNAVAILABLE'
      });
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
    const parent = fs.openSync(path.dirname(claimed), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try {
      // AT_SYMLINK_NOFOLLOW_ANY | AT_RESOLVE_BENEATH | AT_NODELETEBUSY，另对独占原件要求 AT_UNIQUE。
      const flags = 0x0800 | 0x2000 | 0x4000 | (single ? 0x8000 : 0);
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
  matchesBytes: (bytes: Buffer) => boolean, alias?: string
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
      const copy = fs.openSync(claimed, 'wx', 0o600);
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
