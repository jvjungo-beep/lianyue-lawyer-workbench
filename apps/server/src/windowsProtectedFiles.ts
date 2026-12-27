import fs from 'node:fs';
import { createRequire } from 'node:module';
import { win32 } from 'node:path';

type Handle = number | bigint;
type Kernel = { func(signature: string): (...args: unknown[]) => number | bigint };

// 仅按需加载项目现有生产依赖，兼容 pnpm 隔离布局和绿色包展平布局。
function loadBindings() {
  const dsh = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'));
  const local = createRequire(dsh.resolve('@deepseek-ai/dsh-fs-local/package.json'));
  const kernel: Kernel = local('koffi').load('kernel32.dll');
  return {
    volumeName: kernel.func('int __stdcall GetVolumeNameForVolumeMountPointW(const char16_t *, void *, uint32_t)'),
    driveType: kernel.func('uint32_t __stdcall GetDriveTypeW(const char16_t *)'),
    volumeInfo: kernel.func('int __stdcall GetVolumeInformationW(const char16_t *, void *, uint32_t, void *, void *, void *, void *, uint32_t)'),
    open: kernel.func('intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
    info: kernel.func('int __stdcall GetFileInformationByHandle(intptr_t, void *)'),
    close: kernel.func('int __stdcall CloseHandle(intptr_t)'),
    replace: kernel.func('int __stdcall ReplaceFileW(const char16_t *, const char16_t *, const char16_t *, uint32_t, void *, void *)')
  };
}

let bindings: ReturnType<typeof loadBindings> | undefined;
function native() {
  return bindings ??= loadBindings();
}

const volumeRoot = /^\\\\\?\\Volume\{[0-9a-f-]{36}\}\\$/i;
const readWide = (buffer: Buffer) => buffer.toString('utf16le').split('\0', 1)[0];

/** 子目录仍须独立固定（旧档父目录会传入已经固定的卷路径）。 */
function pin(dir: string, api = native()) {
  const { root } = win32.parse(dir);
  let volume = root;
  const buffer = Buffer.alloc(128);
  if (/^[a-z]:\\$/i.test(root) && api.volumeName(root, buffer, 64)) volume = readWide(buffer);
  if (!volumeRoot.test(volume) || api.driveType(volume) !== 3 ||
      !api.volumeInfo(volume, null, 0, null, null, null, buffer.fill(0), 64) || readWide(buffer) !== 'NTFS') {
    throw new Error('需要可按卷标识访问的本机固定 NTFS 目录');
  }

  const held: Handle[] = [];
  const close = () => {
    for (const handle of held.reverse()) {
      if (!api.close(handle)) console.warn('[profile] 受保护目录句柄未能释放');
    }
  };
  try {
    let stableDir = volume;
    for (const child of dir.slice(root.length).split('\\')) {
      if (!child) continue;
      if (child === '.' || child === '..' || /[:/]/.test(child)) throw new Error('目录段无效');
      stableDir = win32.join(stableDir, child);
      // FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES，只共享读。逐级阻止重命名、删除和写重解析点。
      // OPEN_EXISTING + FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT。
      const handle = api.open(stableDir, 0x81, 1, null, 3, 0x02200000, 0);
      if (handle === -1 || handle === -1n) throw new Error('无法固定目录');
      held.push(handle);
      const info = Buffer.alloc(52); // BY_HANDLE_FILE_INFORMATION，首字段为 dwFileAttributes
      if (!api.info(handle, info) || (info.readUInt32LE() & 0x410) !== 0x10) throw new Error('目录不可读或含重解析点');
    }
    return { stableDir, close };
  } catch (error) {
    close();
    throw error;
  }
}

export const windowsProtectedFiles = {
  pin,
  // NTFS 的最终写入时间可能在关闭写句柄后才可见。不能仅以时间变化为由接受新版本。
  closedTemp(tmp: string, open: fs.BigIntStats, data: Buffer) {
    const current = fs.lstatSync(tmp, { bigint: true, throwIfNoEntry: false });
    if (!current?.isFile() || !open.ino || current.dev !== open.dev || current.ino !== open.ino ||
        current.size !== open.size || !fs.readFileSync(tmp).equals(data)) {
      throw Object.assign(new Error('关闭后临时文件已改变，请人工核对'), {
        code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
      });
    }
    return current;
  },
  replace(file: string, tmp: string, backup: string) {
    // 同目录，指定备份以便校验真正移出的版本。不得退回无备份覆盖。
    if (!native().replace(file, tmp, backup, 0, null, null)) throw new Error('ReplaceFileW 失败');
  }
};
