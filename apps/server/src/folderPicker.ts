import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FolderPickerEntry } from '@litigation/shared';

export async function browseFolders(directory?: string) {
  const current = directory || os.homedir();
  if (!path.isAbsolute(current)) throw new Error('请选择绝对路径');
  const resolved = await fs.realpath(current);
  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const folders = await Promise.all(entries
    .filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('.app'))
    .map(async (entry): Promise<FolderPickerEntry | null> => {
      const folderPath = path.join(resolved, entry.name);
      try {
        const stat = await fs.stat(folderPath);
        return { name: entry.name, path: folderPath, addedAt: stat.birthtime.toISOString(), timeSource: 'birthtime' };
      } catch {
        return { name: entry.name, path: folderPath, addedAt: null, timeSource: 'unknown' };
      }
    }));
  const visibleFolders = folders.filter((folder): folder is FolderPickerEntry => folder !== null)
    .sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || '') || a.name.localeCompare(b.name, 'zh-CN'));
  const parent = path.dirname(resolved);
  return { current: resolved, parent: parent === resolved ? null : parent, folders: visibleFolders };
}

export function validateFolderName(rawName: string): string {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) throw new Error('文件夹名称不能为空');
  if (cleaned === '.' || cleaned === '..' || cleaned.startsWith('.')) {
    throw new Error('文件夹名称不能以点开头');
  }
  if (/[<>:"/\\|?*\x00-\x1F]/.test(cleaned)) {
    throw new Error('文件夹名称包含不支持的特殊字符');
  }
  return cleaned;
}

export async function createSubfolder(parentDir: string, name: string): Promise<{ name: string; path: string }> {
  const rawParent = String(parentDir || '').trim();
  if (!rawParent || !path.isAbsolute(rawParent)) throw new Error('请选择有效的父级绝对路径');
  const resolvedParent = await fs.realpath(rawParent);
  const parentStat = await fs.stat(resolvedParent);
  if (!parentStat.isDirectory()) throw new Error('目标位置不是文件夹');

  const safeName = validateFolderName(name);
  const targetPath = path.join(resolvedParent, safeName);
  try {
    await fs.lstat(targetPath);
    throw new Error(`文件夹「${safeName}」已存在`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }
  await fs.mkdir(targetPath);
  return { name: safeName, path: targetPath };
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
