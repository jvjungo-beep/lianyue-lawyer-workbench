import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function browseFolders(directory?: string) {
  const current = directory || os.homedir();
  if (!path.isAbsolute(current)) throw new Error('请选择绝对路径');
  const resolved = await fs.realpath(current);
  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const folders = entries.filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('.app'))
    .map(e => ({ name: e.name, path: path.join(resolved, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const parent = path.dirname(resolved);
  return { current: resolved, parent: parent === resolved ? null : parent, folders };
}

export interface FolderPickResult {
  path: string | null;
  cancelled: boolean;
  error?: string;
}

type PickerRunner = (
  file: string,
  args: string[],
  options: { timeout: number },
  callback: (error: Error | null, stdout: string, stderr: string) => void
) => void;

/**
 * 通过 macOS 原生「访达选目录」弹窗让用户选择文件夹。
 * 仅在 darwin 平台调用方应使用；runner 可注入用于测试。
 */
export function pickFolderNative(
  runner: PickerRunner = (file, args, options, callback) => execFile(file, args, options, callback)
): Promise<FolderPickResult> {
  return new Promise((resolve) => {
    runner(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "选择要由 AI 排查的本地案件总文件夹")'],
      { timeout: 120000 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = `${err.message || ''} ${stderr || ''}`;
          if (msg.includes('-128') || msg.toLowerCase().includes('cancel') || (err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
            resolve({ path: null, cancelled: true });
            return;
          }
          resolve({ path: null, cancelled: false, error: msg.trim() });
          return;
        }
        const picked = stdout.trim().replace(/\/+$/, '') || '/';
        resolve({ path: picked, cancelled: false });
      }
    );
  });
}
