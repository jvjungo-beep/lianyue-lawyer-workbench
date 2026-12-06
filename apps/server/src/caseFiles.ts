import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_COURT_FOLDER, INBOX_FOLDER_PATH, type CaseDocument, type CaseFileNode } from '@litigation/shared';
import { getCaseRow, getDocument, listDocuments, listDocumentsWithSha, upsertDocument } from './db.js';
import {
  assertValidTargetFolder,
  caseEvents,
  computeSha256,
  getUniqueFilePath,
  openFileInLocalApp,
  resolveSafeCasePath,
  sanitizeSegment
} from './caseManager.js';
import { validateFolderName } from './folderPicker.js';

const MAX_NODES = 2500;
const MAX_DEPTH = 10;

export class DocumentConflictError extends Error {
  readonly statusCode = 409;
  readonly status = 409;
  readonly code: string;

  constructor(message: string, code = 'DOCUMENT_CHANGED') {
    super(message);
    this.name = 'DocumentConflictError';
    this.code = code;
  }
}

function validateRelativePath(relPath: string, allowRoot: boolean): string {
  if (typeof relPath !== 'string' || /[\\\0]/.test(relPath) || path.isAbsolute(relPath) || /^[a-z]:/i.test(relPath)) {
    throw new Error('路径必须是案件目录内的相对路径');
  }
  if (!relPath) {
    if (allowRoot) return relPath;
    throw new Error('缺少文件相对路径');
  }
  const segments = relPath.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('路径包含空段或越界段');
  }
  return relPath;
}

function inspectCaseRoot(rootPath: string): void {
  const stat = fs.lstatSync(rootPath, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('案件目录不存在、未挂载或是符号链接');
}

/**
 * Validate every path segment, including intermediate and standard folders.
 * No recursive mkdir or realpath-based follow is used, so a symlink cannot be
 * silently treated as an ordinary case folder.
 */
export function inspectSafeCasePath(
  rootPath: string,
  relPath: string,
  kind: 'file' | 'directory',
  missing: 'reject' | 'allow' | 'createParents' = 'reject'
): { absPath: string; stat: fs.Stats } | null {
  validateRelativePath(relPath, kind === 'directory');
  inspectCaseRoot(rootPath);
  const absRoot = path.resolve(rootPath);
  const target = resolveSafeCasePath(absRoot, relPath);
  if (!relPath) return { absPath: absRoot, stat: fs.lstatSync(absRoot) };
  const segments = relPath.split('/');
  let current = absRoot;
  for (const [index, segment] of segments.entries()) {
    const leaf = index === segments.length - 1;
    current = path.join(current, segment);
    let stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) {
      if (missing === 'reject') throw new Error(`路径不存在：${relPath}`);
      if ((leaf && kind !== 'directory') || missing !== 'createParents') return null;
      try { fs.mkdirSync(current); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      stat = fs.lstatSync(current, { throwIfNoEntry: false });
    }
    const expectDirectory = !leaf || kind === 'directory';
    if (!stat || stat.isSymbolicLink() || (expectDirectory ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error(`路径不是普通${expectDirectory ? '目录' : '文件'}，或中间目录包含符号链接：${relPath}`);
    }
    if (leaf) return { absPath: current, stat };
  }
  return { absPath: target, stat: fs.lstatSync(target) };
}

export function inspectSafeAbsoluteCaseFile(rootPath: string, absPath: string): { absPath: string; stat: fs.Stats } {
  const relPath = path.relative(path.resolve(rootPath), path.resolve(absPath)).split(path.sep).join('/');
  if (!relPath || relPath.startsWith('../')) throw new Error('编辑文件超出案件目录');
  return inspectSafeCasePath(rootPath, relPath, 'file')!;
}

export interface CaseFileSnapshot {
  absPath: string;
  stat: fs.Stats;
  buffer: Buffer;
  sourceSha: string;
}

export function readSafeCaseFile(rootPath: string, relPath: string): CaseFileSnapshot {
  const inspected = inspectSafeCasePath(rootPath, relPath, 'file')!;
  const fd = fs.openSync(inspected.absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    const checked = inspectSafeCasePath(rootPath, relPath, 'file')!.stat;
    if (!stat.isFile() || stat.dev !== checked.dev || stat.ino !== checked.ino) {
      throw new DocumentConflictError(`文件在读取期间已变化：${relPath}`);
    }
    const buffer = fs.readFileSync(fd);
    return { absPath: inspected.absPath, stat, buffer, sourceSha: computeSha256(buffer) };
  } finally {
    fs.closeSync(fd);
  }
}

export function openSafeCaseReadStream(rootPath: string, relPath: string): fs.ReadStream {
  const inspected = inspectSafeCasePath(rootPath, relPath, 'file')!;
  let fd: number;
  try {
    fd = fs.openSync(inspected.absPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EPERM') throw new Error(`不能通过符号链接读取案件文件：${relPath}`);
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    const checked = inspectSafeCasePath(rootPath, relPath, 'file')!.stat;
    if (!stat.isFile() || stat.dev !== checked.dev || stat.ino !== checked.ino) {
      throw new DocumentConflictError(`文件在读取期间已变化：${relPath}`);
    }
    return fs.createReadStream(inspected.absPath, { fd, autoClose: true });
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

export function findDuplicateDocumentOnDisk(caseId: string, rootPath: string, sha256: string): CaseDocument | undefined {
  for (const doc of listDocumentsWithSha(caseId, sha256)) {
    try {
      if (readSafeCaseFile(rootPath, doc.relPath).sourceSha === sha256) return doc;
    } catch {
      // A stale or unavailable original cannot stand in for the incoming file.
    }
  }
  return undefined;
}

export function getUniqueCaseFilePath(caseId: string, rootPath: string, folderPath: string, fileName: string) {
  const reservedNames = new Set(listDocuments(caseId)
    .filter((doc) => doc.folderPath === folderPath)
    .map((doc) => doc.fileName));
  return getUniqueFilePath(resolveSafeCasePath(rootPath, folderPath), fileName, reservedNames);
}

function assertExpectedSha(rootPath: string, relPath: string, expectedSha: string): CaseFileSnapshot {
  const current = readSafeCaseFile(rootPath, relPath);
  if (current.sourceSha !== expectedSha) {
    throw new DocumentConflictError('文件已被其他窗口或本地应用修改，请重新读取后再保存');
  }
  return current;
}

/** Atomic same-directory write; expectedSha is checked again immediately before rename. */
export function atomicWriteCaseFile(
  rootPath: string,
  relPath: string,
  content: string | Buffer,
  expectedSha?: string
): { sourceSha: string } {
  validateRelativePath(relPath, false);
  inspectSafeCasePath(rootPath, relPath, 'file', expectedSha ? 'reject' : 'allow');
  if (expectedSha) assertExpectedSha(rootPath, relPath, expectedSha);
  const parent = path.posix.dirname(relPath);
  const parentRel = parent === '.' ? '' : parent;
  inspectSafeCasePath(rootPath, parentRel, 'directory', 'createParents');
  const tempRel = path.posix.join(parentRel, `.case-write-${crypto.randomUUID()}.tmp`);
  const tempAbs = path.join(rootPath, ...tempRel.split('/'));
  const targetAbs = path.join(rootPath, ...relPath.split('/'));
  const fd = fs.openSync(tempAbs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let renamed = false;
  try {
    const tempStat = fs.fstatSync(fd);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    const tempChecked = inspectSafeCasePath(rootPath, tempRel, 'file')!.stat;
    if (tempChecked.dev !== tempStat.dev || tempChecked.ino !== tempStat.ino) throw new Error('临时写入路径已变化');
    inspectSafeCasePath(rootPath, parentRel, 'directory');
    if (expectedSha) assertExpectedSha(rootPath, relPath, expectedSha);
    else inspectSafeCasePath(rootPath, relPath, 'file', 'allow');
    fs.renameSync(tempAbs, targetAbs);
    renamed = true;
    return { sourceSha: computeSha256(Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8')) };
  } finally {
    fs.closeSync(fd);
    if (!renamed) {
      try {
        const temp = inspectSafeCasePath(rootPath, tempRel, 'file', 'allow');
        if (temp) fs.unlinkSync(temp.absPath);
      } catch { /* Never follow a changed temporary path. */ }
    }
  }
}

const documentWriteTails = new Map<string, Promise<void>>();

/** Serialize every editor write for one document, including the final hash check. */
export async function withDocumentWriteLock<T>(docId: string, operation: () => Promise<T>): Promise<T> {
  const previous = documentWriteTails.get(docId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => current);
  documentWriteTails.set(docId, tail);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (documentWriteTails.get(docId) === tail) {
      documentWriteTails.delete(docId);
      void tail.catch(() => undefined);
    }
  }
}

export function requireExpectedSha(expectedSha: unknown): string {
  if (typeof expectedSha !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha)) {
    throw new DocumentConflictError('保存缺少有效的 expectedSha，请先重新读取文件', 'DOCUMENT_SHA_REQUIRED');
  }
  return expectedSha.toLowerCase();
}

export function listCaseFileTree(caseId: string): CaseFileNode[] {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  inspectSafeCasePath(row.rootPath, '', 'directory');
  const documentIds = new Map(listDocuments(caseId).map((doc) => [doc.relPath.replace(/\\/g, '/'), doc.id]));
  let visited = 0;

  const readDirectory = (absPath: string, relPath: string, depth: number): CaseFileNode[] => {
    if (depth > MAX_DEPTH) throw new Error(`文件树超过 ${MAX_DEPTH} 层，结果不完整；未返回截断树`);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(absPath, { withFileTypes: true }); } catch (error) {
      throw new Error(`读取案件目录失败：${relPath || '案件根目录'}：${error instanceof Error ? error.message : String(error)}`);
    }
    return entries
      .filter((entry) => !entry.name.startsWith('.') && !entry.isSymbolicLink())
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'))
      .flatMap((entry): CaseFileNode[] => {
        if (visited >= MAX_NODES) throw new Error(`文件树超过 ${MAX_NODES} 个节点，结果不完整；未返回截断树`);
        visited += 1;
        const childAbs = path.join(absPath, entry.name);
        const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const inspected = inspectSafeCasePath(row.rootPath, childRel, 'directory')!;
          return [{
            name: entry.name,
            relPath: childRel,
            kind: 'directory',
            children: readDirectory(inspected.absPath, childRel, depth + 1)
          }];
        }
        if (!entry.isFile()) return [];
        const stat = inspectSafeCasePath(row.rootPath, childRel, 'file')!.stat;
        return [{
          name: entry.name,
          relPath: childRel,
          kind: 'file',
          docId: documentIds.get(childRel),
          ext: path.extname(entry.name).toLowerCase(),
          sizeBytes: stat.size
        }];
      });
  };

  return readDirectory(row.rootPath, '', 0);
}

/** 只读列出案件内真实目录，供归档目录推荐使用；目录树不完整时返回空数组。 */
export function listCaseDirectories(caseId: string): string[] {
  try {
    const dirs: string[] = [];
    const walk = (nodes: CaseFileNode[]): void => {
      for (const node of nodes) {
        if (node.kind !== 'directory') continue;
        dirs.push(node.relPath);
        if (node.children?.length) walk(node.children);
      }
    };
    walk(listCaseFileTree(caseId));
    return dirs;
  } catch {
    return [];
  }
}

export async function openCaseFileLocally(caseId: string, relPath: string, reveal = false): Promise<void> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const inspected = inspectSafeCasePath(row.rootPath, relPath, 'file')!;
  await openFileInLocalApp(inspected.absPath, reveal);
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
  if (cleanParent.split('/').some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
    throw new Error('父级目录路径不合法');
  }
  validateRelativePath(cleanParent, true);
  inspectSafeCasePath(row.rootPath, cleanParent, 'directory');
  const childRel = cleanParent ? `${cleanParent}/${safeName}` : safeName;
  if (inspectSafeCasePath(row.rootPath, childRel, 'directory', 'allow')) {
    throw new Error(`目录「${safeName}」已存在`);
  }
  inspectSafeCasePath(row.rootPath, cleanParent, 'directory');
  const targetAbs = resolveSafeCasePath(row.rootPath, childRel);
  fs.mkdirSync(targetAbs);
  inspectSafeCasePath(row.rootPath, childRel, 'directory');
  return { name: safeName, relPath: childRel };
}

/** Safe drop-in for document move/rename routes; validates both source and every target segment. */
export function moveCaseDocumentSafely(
  docId: string,
  targetFolderPath: string,
  newFileName?: string,
  metaPatch: Partial<CaseDocument> = {}
): CaseDocument {
  const doc = getDocument(docId);
  if (!doc) throw new Error(`Document ${docId} not found`);
  const caseRow = getCaseRow(doc.caseId);
  if (!caseRow) throw new Error(`Case ${doc.caseId} not found`);
  inspectSafeCasePath(caseRow.rootPath, doc.relPath, 'file');
  assertValidTargetFolder(doc.caseId, targetFolderPath);
  const targetAbs = resolveSafeCasePath(caseRow.rootPath, targetFolderPath);
  if (!fs.lstatSync(targetAbs, { throwIfNoEntry: false })) {
    inspectSafeCasePath(caseRow.rootPath, targetFolderPath, 'directory', 'createParents');
  } else {
    inspectSafeCasePath(caseRow.rootPath, targetFolderPath, 'directory');
  }
  const targetDirAbs = resolveSafeCasePath(caseRow.rootPath, targetFolderPath);
  const oldAbs = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
  let desiredName = newFileName ? sanitizeSegment(newFileName, doc.fileName) : doc.fileName;
  if (doc.ext && !desiredName.toLowerCase().endsWith(doc.ext.toLowerCase())) desiredName = `${desiredName}${doc.ext}`;
  let finalAbs = path.join(targetDirAbs, desiredName);
  let finalName = desiredName;
  let didRename = false;
  if (path.resolve(finalAbs) !== path.resolve(oldAbs)) {
    const unique = getUniqueFilePath(targetDirAbs, desiredName);
    finalAbs = unique.absPath;
    finalName = unique.fileName;
    const finalRel = path.posix.join(targetFolderPath.replace(/\\/g, '/'), finalName);
    inspectSafeCasePath(caseRow.rootPath, finalRel, 'file', 'allow');
    inspectSafeCasePath(caseRow.rootPath, doc.relPath, 'file');
    inspectSafeCasePath(caseRow.rootPath, targetFolderPath, 'directory');
    fs.renameSync(oldAbs, finalAbs);
    didRename = true;
  }
  const newRelPath = path.posix.join(targetFolderPath.replace(/\\/g, '/'), finalName);
  const updated: CaseDocument = {
    ...doc,
    ...metaPatch,
    folderPath: targetFolderPath,
    fileName: finalName,
    relPath: newRelPath,
    isArchived: targetFolderPath !== INBOX_FOLDER_PATH,
    needsReview: metaPatch.needsReview ?? (targetFolderPath === INBOX_FOLDER_PATH),
    updatedAt: new Date().toISOString()
  };
  try {
    upsertDocument(updated);
  } catch (err) {
    if (didRename) {
      try { fs.renameSync(finalAbs, oldAbs); } catch { /* best-effort rollback */ }
    }
    throw err;
  }
  caseEvents.emit('case_update', { caseId: doc.caseId, type: 'doc_moved', docId: doc.id });
  return updated;
}
