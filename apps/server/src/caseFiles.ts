import fs from 'node:fs';
import path from 'node:path';
import type { CaseFileNode } from '@litigation/shared';
import { getCaseRow, listDocuments } from './db.js';
import { openFileInLocalApp, resolveSafeCasePath } from './caseManager.js';
import { validateFolderName } from './folderPicker.js';

const MAX_NODES = 2500;
const MAX_DEPTH = 10;

export function listCaseFileTree(caseId: string): CaseFileNode[] {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const documentIds = new Map(listDocuments(caseId).map((doc) => [doc.relPath.replace(/\\/g, '/'), doc.id]));
  let visited = 0;

  const readDirectory = (absPath: string, relPath: string, depth: number): CaseFileNode[] => {
    if (depth > MAX_DEPTH || visited >= MAX_NODES) return [];
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(absPath, { withFileTypes: true }); } catch { return []; }
    return entries
      .filter((entry) => !entry.name.startsWith('.') && !entry.isSymbolicLink())
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'))
      .flatMap((entry): CaseFileNode[] => {
        if (visited >= MAX_NODES) return [];
        visited += 1;
        const childAbs = path.join(absPath, entry.name);
        const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          return [{
            name: entry.name,
            relPath: childRel,
            kind: 'directory',
            children: readDirectory(childAbs, childRel, depth + 1)
          }];
        }
        if (!entry.isFile()) return [];
        let sizeBytes = 0;
        try { sizeBytes = fs.statSync(childAbs).size; } catch { /* Keep the file visible even when stat fails. */ }
        return [{
          name: entry.name,
          relPath: childRel,
          kind: 'file',
          docId: documentIds.get(childRel),
          ext: path.extname(entry.name).toLowerCase(),
          sizeBytes
        }];
      });
  };

  return readDirectory(row.rootPath, '', 0);
}

export async function openCaseFileLocally(caseId: string, relPath: string, reveal = false): Promise<void> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const absPath = resolveSafeCasePath(row.rootPath, relPath);
  const stat = fs.lstatSync(absPath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('目标不是可打开的普通文件');
  await openFileInLocalApp(absPath, reveal);
}

export function createCaseSubfolder(
  caseId: string,
  parentRelPath: string,
  folderName: string
): { name: string; relPath: string } {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const safeName = validateFolderName(folderName);
  const cleanParent = String(parentRelPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleanParent) {
    if (cleanParent.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
      throw new Error('父级目录路径不合法');
    }
    const parentAbs = resolveSafeCasePath(row.rootPath, cleanParent);
    const parentStat = fs.lstatSync(parentAbs);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new Error('父级路径不是本案内的有效文件夹');
    }
  }
  const childRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  const targetAbs = resolveSafeCasePath(row.rootPath, childRel);
  if (fs.existsSync(targetAbs)) {
    throw new Error(`目录「${safeName}」已存在`);
  }
  fs.mkdirSync(targetAbs);
  return { name: safeName, relPath: childRel };
}
