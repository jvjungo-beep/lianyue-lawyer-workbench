import fs from 'node:fs';
import path from 'node:path';
import type { CaseFileNode } from '@litigation/shared';
import { getCaseRow, listDocuments } from './db.js';
import { openFileInLocalApp, resolveSafeCasePath } from './caseManager.js';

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
