import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  LITIGATION_TEMPLATES,
  type CaseBusinessCategory,
  type CaseProfile,
  type CaseWorkStatus,
  type LitigationTemplateKey,
  type PartyInfo,
  type PartyPosition
} from '@litigation/shared';

/** 随案卷文件夹走、可跨电脑同步的案件元数据文件（不得包含任何绝对路径）。 */
export const PORTABLE_METADATA_FILE = '_案件元数据.json';
export const LEGACY_PROFILE_REL_PATH = path.join('01_基础信息与代理手续', 'case_profile.json');
export const NOT_A_CASE_MARKER = '_并非案件项目.md';
export const PORTABLE_METADATA_VERSION = 1;

const MAX_METADATA_BYTES = 512 * 1024;
const WORK_STATUSES: readonly CaseWorkStatus[] = ['preparing', 'active', 'pending_archive', 'archived'];
const BUSINESS_CATEGORIES: readonly CaseBusinessCategory[] = ['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy'];
const PARTY_POSITIONS: readonly PartyPosition[] = ['plaintiff', 'defendant', 'third_party', 'appellant', 'appellee'];

export interface PortableCaseMetadata extends CaseProfile {
  metadataVersion: number;
}

export interface ReadPortableMetadataResult {
  profile: Partial<CaseProfile>;
  source: 'portable' | 'legacy';
  filePath: string;
  updatedAt: string;
}

export type PortableMetadataFileState = 'missing' | 'ok' | 'invalid';

// 目录改名或增加文件不改变身份。绝对路径不作为归属依据，也不写入同步文件。
export function directoryIdentity(dir: string): string {
  const stat = fs.statSync(dir, { bigint: true });
  if (!stat.isDirectory()) throw new Error('保存位置不是目录');
  const key = [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
  return crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

export function portableMetadataPath(rootPath: string): string {
  return path.join(rootPath, PORTABLE_METADATA_FILE);
}

export function legacyProfilePath(rootPath: string): string {
  return path.join(rootPath, LEGACY_PROFILE_REL_PATH);
}

export function portableIdFromProfile(profile: Partial<CaseProfile> | null | undefined): string | null {
  const value = profile?.caseId;
  return typeof value === 'string' && /^case_[a-f0-9]{8,32}$/.test(value) ? value : null;
}

export function isPortableCaseId(value: unknown): value is string {
  return typeof value === 'string' && /^case_[a-f0-9]{8,32}$/.test(value);
}

export function readCaseMetadataFile(filePath: string): Record<string, unknown> | null {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_METADATA_BYTES) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function portableMetadataFileState(rootPath: string): PortableMetadataFileState {
  const filePath = portableMetadataPath(rootPath);
  if (!fs.existsSync(filePath)) return 'missing';
  return readCaseMetadataFile(filePath) ? 'ok' : 'invalid';
}

/**
 * 读取案卷内元数据：根目录 `_案件元数据.json` 优先，旧 `01_.../case_profile.json` 兜底。
 * 损坏、超大、软链或非对象 JSON 一律视为不可读，绝不抛出到案件列表。
 */
export function readPortableCaseMetadata(rootPath: string): ReadPortableMetadataResult | null {
  for (const [source, filePath] of [
    ['portable', portableMetadataPath(rootPath)],
    ['legacy', legacyProfilePath(rootPath)]
  ] as const) {
    const raw = readCaseMetadataFile(filePath);
    if (!raw) continue;
    const profile = raw as Partial<CaseProfile> & { metadataVersion?: unknown };
    const updatedAt = typeof profile.updatedAt === 'string' ? profile.updatedAt : '';
    return { profile, source, filePath, updatedAt };
  }
  return null;
}

function atomicWriteText(filePath: string, content: string, mode = 0o600): void {
  const directory = path.dirname(filePath);
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
    throw new Error(`案卷目录不存在，拒绝写入元数据：${directory}`);
  }
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    throw new Error(`案卷元数据不能是符号链接：${filePath}`);
  }
  const temporary = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(fd, content, 'utf-8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temporary, { force: true });
  }
}

export function portableProfileForWrite(profile: CaseProfile): PortableCaseMetadata {
  const clean: CaseProfile = {
    ...profile,
    // 绝对路径字段绝不能进入同步文件。
    workingRootPath: undefined,
    updatedAt: new Date().toISOString()
  };
  return { ...clean, metadataVersion: PORTABLE_METADATA_VERSION };
}

/** 只写根目录可移植元数据；不会创建案卷根目录，也不会创建旧 01_... 目录。 */
export function writePortableCaseMetadata(rootPath: string, profile: CaseProfile): string {
  const filePath = portableMetadataPath(rootPath);
  atomicWriteText(filePath, `${JSON.stringify(portableProfileForWrite(profile), null, 2)}\n`);
  return filePath;
}

/** 写旧版 `01_.../case_profile.json`；仅在目标目录已存在时使用。 */
export function writeLegacyCaseProfileFile(rootPath: string, profile: CaseProfile): string {
  const filePath = legacyProfilePath(rootPath);
  atomicWriteText(filePath, `${JSON.stringify(profile, null, 2)}\n`);
  return filePath;
}

/**
 * 将磁盘元数据合并进本机 profile。磁盘字段优先，但绝不覆盖本机 caseId；
 * `workingRootPath` 是旧版本地字段，永远不从同步文件带回。
 */
export function mergePortableProfile(base: CaseProfile, disk: Partial<CaseProfile> | null | undefined): CaseProfile {
  if (!disk) return { ...base };
  const next: CaseProfile = { ...base };
  const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
  const partyList = (value: unknown): PartyInfo[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const list: PartyInfo[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const name = text((item as PartyInfo).name);
      if (!name) continue;
      const aliases = Array.isArray((item as PartyInfo).aliases)
        ? (item as PartyInfo).aliases!.filter((alias): alias is string => typeof alias === 'string')
        : [];
      const roleLabel = text((item as PartyInfo).roleLabel)?.trim();
      list.push(roleLabel ? { name, aliases, roleLabel } : { name, aliases });
    }
    return list;
  };

  const caseName = text(disk.caseName);
  if (caseName?.trim()) next.caseName = caseName.trim();
  const caseNumber = text(disk.caseNumber);
  if (caseNumber !== undefined) next.caseNumber = caseNumber.trim();
  const court = text(disk.court);
  if (court !== undefined) next.court = court.trim();
  const causeOfAction = text(disk.causeOfAction);
  if (causeOfAction !== undefined) next.causeOfAction = causeOfAction.trim();
  const stage = text(disk.stage);
  if (stage?.trim()) next.stage = stage.trim();
  const attorney = text(disk.attorney);
  if (attorney !== undefined) next.attorney = attorney.trim();
  if (disk.workStatus && WORK_STATUSES.includes(disk.workStatus)) next.workStatus = disk.workStatus;
  if (typeof disk.workStatusManuallySet === 'boolean') next.workStatusManuallySet = disk.workStatusManuallySet;
  if (disk.businessCategory && BUSINESS_CATEGORIES.includes(disk.businessCategory)) next.businessCategory = disk.businessCategory;
  if (disk.ourPosition && PARTY_POSITIONS.includes(disk.ourPosition)) next.ourPosition = disk.ourPosition;
  if (typeof disk.excluded === 'boolean') next.excluded = disk.excluded;
  const excludedAt = text(disk.excludedAt);
  if (excludedAt !== undefined) next.excludedAt = excludedAt || undefined;
  const closedDate = text(disk.closedDate);
  if (closedDate !== undefined) next.closedDate = closedDate || undefined;
  const archiveNo = text(disk.archiveNo);
  if (archiveNo !== undefined) next.archiveNo = archiveNo || undefined;
  const archivedAt = text(disk.archivedAt);
  if (archivedAt !== undefined) next.archivedAt = archivedAt || undefined;
  if (disk.templateKey && Object.prototype.hasOwnProperty.call(LITIGATION_TEMPLATES, disk.templateKey)) {
    next.templateKey = disk.templateKey as LitigationTemplateKey;
  }
  if (typeof disk.autoArchiveThreshold === 'number' && Number.isFinite(disk.autoArchiveThreshold)
    && disk.autoArchiveThreshold >= 0 && disk.autoArchiveThreshold <= 1) {
    next.autoArchiveThreshold = disk.autoArchiveThreshold;
  }
  const ourParties = partyList(disk.ourParties);
  if (ourParties) next.ourParties = ourParties;
  const opponentParties = partyList(disk.opponentParties);
  if (opponentParties) next.opponentParties = opponentParties;
  const thirdParties = partyList(disk.thirdParties);
  if (thirdParties) next.thirdParties = thirdParties;
  const notes = text(disk.notes);
  if (notes !== undefined) next.notes = notes;
  // 可移植文件不得携带本机绝对路径；磁盘上的旧值也一并丢弃。
  next.workingRootPath = undefined;
  return next;
}

export function notACaseMarkerPath(rootPath: string): string {
  return path.join(rootPath, NOT_A_CASE_MARKER);
}

export function hasNotACaseMarker(rootPath: string): boolean {
  try {
    return fs.lstatSync(notACaseMarkerPath(rootPath)).isFile();
  } catch {
    return false;
  }
}

/** 跨机排除：元数据 excluded=true 或案卷根目录存在「并非案件项目」标记。 */
export function isPortableExcluded(rootPath: string): boolean {
  const disk = readPortableCaseMetadata(rootPath);
  if (disk?.profile.excluded === true) return true;
  return hasNotACaseMarker(rootPath);
}

export function notACaseMarkerContent(profile: CaseProfile, markedAt: string): string {
  return `---\n标识类型: 并非案件项目\n原案件ID: ${profile.caseId}\n原案件名称: ${profile.caseName.replace(/[\r\n]+/g, ' ')}\n标记时间: ${markedAt}\n原工作状态: ${profile.workStatus || 'active'}\n---\n\n# 并非案件项目\n\n本目录经律师人工确认属于资料包或其他非案件材料集合，不作为独立案件项目统计。\n\n- 本标识由连越律师工作台生成。\n- 原目录及其中材料未被移动或删除。\n- 如需恢复，请在工作台的「并非案件项目」分类中点击恢复；恢复后本标识文件将被移除。\n`;
}

export function writeNotACaseMarker(rootPath: string, profile: CaseProfile, markedAt: string): string {
  const filePath = path.join(rootPath, NOT_A_CASE_MARKER);
  atomicWriteText(filePath, notACaseMarkerContent(profile, markedAt));
  return filePath;
}

export function removeNotACaseMarker(rootPath: string): void {
  fs.rmSync(path.join(rootPath, NOT_A_CASE_MARKER), { force: true });
}

/**
 * 手动登记优先级高于历史排除标记：清除案卷内 excluded 与人工标记，
 * 保留其他案件资料。返回是否实际清除了内容。
 */
export function clearPortableExclusion(rootPath: string): boolean {
  const hadMarker = hasNotACaseMarker(rootPath);
  removeNotACaseMarker(rootPath);
  let cleared = hadMarker;
  for (const filePath of [portableMetadataPath(rootPath), legacyProfilePath(rootPath)]) {
    const raw = readCaseMetadataFile(filePath);
    if (!raw) continue;
    const hadExcluded = raw.excluded === true || raw.excludedAt !== undefined;
    if (!hadExcluded) continue;
    const next: Record<string, unknown> = {
      ...raw,
      excluded: false,
      updatedAt: new Date().toISOString()
    };
    delete next.excludedAt;
    atomicWriteText(filePath, `${JSON.stringify(next, null, 2)}\n`);
    cleared = true;
  }
  return cleared;
}
