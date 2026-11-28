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
