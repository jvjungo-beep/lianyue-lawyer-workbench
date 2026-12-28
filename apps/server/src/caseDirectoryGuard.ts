import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, CaseProfile } from '@litigation/shared';
import { getPortableId } from './caseIdentity.js';
import { caseIdentityMarkerPath, readCaseIdentityMarker } from './caseIdentityMarker.js';
import {
  directoryIdentity, isPortableCaseId, legacyProfilePath, mergePortableProfile, notACaseMarkerPath,
  portableMetadataPath, readCaseMetadataFile
} from './casePortableMetadata.js';
import { getCaseRow, getDb, getDocument } from './db.js';
import { isPathInside } from './excludedSyncRoots.js';
import {
  canonicalPathForGuard, isIgnoredSyncNoiseFile, isNutstoreConflictFileName, normalizeSyncPathNFC
} from './nutstoreGuard.js';

export interface CaseDirectoryCheck {
  expectedDirectory?: string;
  targetDir?: string;
  expectedTarget?: string;
}

function conflict(reason: string): never {
  throw Object.assign(new Error(`${reason}，请核对案件、重新定位或手动勾选登记后再选择保存位置`), {
    statusCode: 409, code: 'CASE_DIRECTORY_CONFLICT'
  });
}

function digest(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export { directoryIdentity };

function entry(file: string) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function checkConflictCopies(dir: string, prefix: RegExp): void {
  for (const name of fs.readdirSync(dir)) {
    if (!prefix.test(name.normalize('NFC'))) continue;
    if (isIgnoredSyncNoiseFile(name) && isNutstoreConflictFileName(name)) conflict('案卷身份或元数据存在冲突副本');
  }
}

function verifyRoot(root: string, portableId: string | null, registered: boolean): void {
  checkConflictCopies(root, /^_案件(?:标识|元数据)/);
  const marker = readCaseIdentityMarker(root);
  if (marker.state === 'invalid') conflict('案件标识不可读');
  if (marker.state === 'ok' && marker.marker.portableCaseId !== portableId) conflict('案件标识与本机绑定不一致');
  const legacy = legacyProfilePath(root);
  const parent = entry(path.dirname(legacy));
  if (parent?.isSymbolicLink()) conflict('旧档案目录不能是符号链接');
  if (parent?.isDirectory()) checkConflictCopies(path.dirname(legacy), /^case_profile/i);
  if (entry(notACaseMarkerPath(root))) conflict('目录已标为非案件项目');
  if (entry(path.join(root, '_案件摘要.md'))?.isSymbolicLink()) conflict('案件摘要不能是符号链接');
  if (!registered && marker.state !== 'ok') conflict('旧案缺少可信的本机目录登记或案件标识');
}

export function profileFileVersion(file: string) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`;
}

function readVerifiedMetadata(root: string, portableId: string | null) {
  // 两份文件必须分别检查，不能让正常的新文件遮住异案旧档，或用旧档掩盖损坏的新文件。
  const files = [portableMetadataPath(root), legacyProfilePath(root)];
  const versions = files.map(profileFileVersion);
  let preferred: Partial<CaseProfile> | undefined;
  let secondary: Partial<CaseProfile> | undefined;
  for (const [i, file] of files.entries()) {
    if (!versions[i]) continue;
    const metadata = readCaseMetadataFile(file);
    if (!metadata) conflict('案卷元数据不可读');
    if (metadata.caseId !== undefined && (!isPortableCaseId(metadata.caseId) || metadata.caseId !== portableId)) {
      conflict('案卷元数据与本机绑定不一致');
    }
    if (preferred) secondary = metadata;
    else preferred = metadata;
  }
  if (files.some((file, i) => versions[i] !== profileFileVersion(file))) conflict('案卷元数据在核对期间已变更');
  return { preferred, secondary, portable: versions[0], legacy: versions[1] };
}

function pathKey(dir: string): string {
  const value = normalizeSyncPathNFC(dir);
  return process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;
}

// 已核实的本案根就是案内的归属边界。嵌套登记的子案可写本案，父案不能写入子案。
function ancestors(dir: string, boundary: string): string[] {
  const result = [dir];
  while (pathKey(dir) !== pathKey(boundary) && path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
    result.push(dir);
  }
  return result;
}

function resolveTarget(requested: string, root: string, rootReal: string) {
  if (!path.isAbsolute(requested)) conflict('保存位置须为绝对路径');
  let probe = path.resolve(requested);
  const missing: string[] = [];
  while (!entry(probe)) {
    if (path.dirname(probe) === probe) conflict('保存位置离线');
    missing.unshift(path.basename(probe));
    probe = path.dirname(probe);
  }
  const real = fs.realpathSync.native(probe);
  const targetPath = path.join(real, ...missing);
  const targetInsideCase = isPathInside(rootReal, targetPath);
  if (!targetInsideCase && (missing.length || isPathInside(root, requested) || isPathInside(rootReal, requested))) {
    conflict('保存位置离线或通过符号链接跳到案外');
  }
  if (entry(probe)?.isSymbolicLink()) conflict('保存位置不能是符号链接');
  // 同时检查实际路径和选择路径，防止借其他案件下的链接把案内位置伪装为案外。
  const chain = ancestors(real, rootReal);
  const parents = new Set([...chain, ...ancestors(probe, isPathInside(root, probe) ? root : rootReal), rootReal, root]);
  return { targetPath, targetInsideCase, parents, chain };
}

interface Registration {
  id: string;
  root_path: string;
  directory_id: string | null;
  mapping_version: number;
}

/** 普通取件只拦明确的异案归属。老库可无绑定，读取不补登记，也不要求稿件仍是登记时的版本。 */
export function guardDocumentRead(doc: CaseDocument, rootPath: string) {
  const root = path.resolve(rootPath);
  const source = path.dirname(path.resolve(root, doc.relPath));
  function changed(): never {
    throw Object.assign(new Error('文件目录归属冲突或已变更，请核对案件目录并重新打开文件'), {
      statusCode: 409, code: 'CASE_DIRECTORY_CONFLICT'
    });
  }
  function snapshot(dir: string) {
    if (!isPathInside(root, dir)) changed();
    const rows = getDb().prepare(`SELECT id, root_path, directory_id, portable_id FROM cases
      LEFT JOIN case_directory_registration ON cases.id = case_directory_registration.case_id
      LEFT JOIN case_identity_bindings ON cases.id = case_identity_bindings.local_case_id`).all();
    const own = rows.find(row => row.id === doc.caseId);
    if (!own || own.root_path !== rootPath) changed();
    const others = rows.filter(row => row.id !== doc.caseId);
    const paths = new Set(others.map(row => pathKey(String(row.root_path))));
    const entities = new Set(others.map(row => row.directory_id));
    const ids = new Set(others.map(row => row.portable_id ?? row.id));
    return ancestors(dir, root).map(parent => {
      const identity = directoryIdentity(parent);
      if (entities.has(identity) || paths.has(pathKey(parent))) changed();
      const marker = readCaseIdentityMarker(parent);
      const legacy = legacyProfilePath(parent);
      const owners = [
        marker.state === 'ok' ? marker.marker.portableCaseId : undefined,
        readCaseMetadataFile(portableMetadataPath(parent))?.caseId,
        entry(path.dirname(legacy))?.isDirectory() ? readCaseMetadataFile(legacy)?.caseId : undefined
      ];
      for (const id of owners) {
        if (isPortableCaseId(id) && (own.portable_id ? id !== own.portable_id : ids.has(id))) changed();
      }
      return identity;
    }).join('/');
  }
  const expected = snapshot(source);
  return (openedRelPath: string) => {
    const latest = getDocument(doc.id);
    if (latest?.caseId !== doc.caseId || latest.relPath !== doc.relPath || snapshot(source) !== expected) changed();
    const opened = path.dirname(path.resolve(root, openedRelPath));
    if (opened !== source) snapshot(opened);
  };
}

function checkOwners(others: Registration[], parents: Set<string>, rootReal: string) {
  const otherIds = new Set(others.map(item => item.directory_id));
  const paths = new Set([...parents].map(pathKey));
  const checked = new Set<string>();
  for (const dir of parents) {
    const real = fs.realpathSync.native(dir);
    if (checked.has(real)) continue;
    checked.add(real);
    paths.add(pathKey(real));
    if (otherIds.has(directoryIdentity(real))) conflict('保存位置或上级目录已登记给另一案件');
    if (real === rootReal) continue;
    checkConflictCopies(real, /^_案件(?:标识|元数据)/);
    if (entry(caseIdentityMarkerPath(real)) || entry(portableMetadataPath(real)) ||
        entry(legacyProfilePath(real)) || entry(notACaseMarkerPath(real))) {
      conflict('保存位置或上级目录另有案件身份');
    }
  }
  for (const other of others) {
    if (paths.has(pathKey(other.root_path)) || paths.has(pathKey(canonicalPathForGuard(other.root_path)))) {
      conflict('保存位置或上级目录已归另一案件');
    }
  }
}

/** 只读核验。预检时冻结当时已有的目录，允许在核验通过后逐级建立案内子目录。 */
export function verifyCaseDirectory(caseId: string, options: CaseDirectoryCheck = {}) {
  const rows = getDb().prepare(`SELECT id, root_path, COALESCE(mapping_version, 1) AS mapping_version, directory_id
    FROM cases LEFT JOIN case_directory_registration ON cases.id = case_directory_registration.case_id`).all() as unknown as Registration[];
  const registration = rows.find(row => row.id === caseId);
  if (!registration) throw Object.assign(new Error('案件不存在'), { statusCode: 404, code: 'CASE_NOT_FOUND' });
  const rootPath = registration.root_path;
  const portableId = getPortableId(caseId);
  try {
    if (!path.isAbsolute(rootPath) || entry(rootPath)?.isSymbolicLink()) conflict('案件目录不是可信的真实路径');
    const rootReal = fs.realpathSync.native(rootPath);
    const identity = directoryIdentity(rootReal);
    if (registration.directory_id && registration.directory_id !== identity) conflict('案件目录与登记时的实体不一致');
    verifyRoot(rootReal, portableId, !!registration.directory_id);
    // 明确指认的无标识旧案在首次写档时按既有规则绑定本机 ID，这不构成换案。
    const directoryToken = digest(caseId, portableId ?? caseId, registration.mapping_version, normalizeSyncPathNFC(rootReal), identity);
    if (options.expectedDirectory !== undefined && options.expectedDirectory !== directoryToken) conflict('所选案件目录已变更');
    const target = options.targetDir === undefined ? rootReal : options.targetDir;
    const { targetPath, targetInsideCase, parents, chain } = resolveTarget(target, rootPath, rootReal);
    checkOwners(rows.filter(row => row.id !== caseId), parents, rootReal);
    const row = getCaseRow(caseId);
    if (!row || row.rootPath !== rootPath) conflict('案件目录在核对期间已变更');
    const { preferred, secondary, portable, legacy } = readVerifiedMetadata(rootReal, portableId);
    const profile = mergePortableProfile(row.profile, preferred);
    if (profile.excluded) conflict('该案件已排除');
    let targetToken = digest(directoryToken, normalizeSyncPathNFC(targetPath));
    let matched = options.expectedTarget === undefined;
    for (const dir of chain.reverse()) {
      targetToken = digest(targetToken, normalizeSyncPathNFC(dir), directoryIdentity(dir));
      if (options.expectedTarget === targetToken) matched = true;
    }
    if (!matched) conflict('保存位置或上级目录已变更');
    if (directoryIdentity(rootPath) !== identity) conflict('案件目录在核对期间已变更');
    return { rootPath, rootReal, profile, secondary, directoryToken, targetPath, targetToken, targetInsideCase,
      fileVersions: { portable, legacy, summary: profileFileVersion(path.join(rootReal, '_案件摘要.md')) } };
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) throw error;
    conflict('案件目录或保存位置离线、不可访问');
  }
}
