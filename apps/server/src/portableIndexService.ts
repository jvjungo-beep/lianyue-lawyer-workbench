import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseMetadataIssue,
  PortableMetadataExportResult,
  PortableMetadataRebuildResult
} from '@litigation/shared';
import { getCaseRow, listCases, saveCaseRow } from './db.js';
import { casePathAliases, registerExistingCaseFolder } from './caseManager.js';
import { ensureCaseIdentityBinding, findCaseByPortableId, getPortableId } from './caseIdentity.js';
import {
  isPortableExcluded,
  mergePortableProfile,
  portableIdFromProfile,
  portableMetadataFileState,
  portableMetadataPath,
  PORTABLE_METADATA_FILE,
  readPortableCaseMetadata,
  writePortableCaseMetadata
} from './casePortableMetadata.js';

export interface ExportPortableMetadataOptions {
  dryRun?: boolean;
  caseIds?: string[];
}

export interface RebuildPortableMetadataOptions {
  dryRun?: boolean;
  roots?: string[];
  maxDepth?: number;
  maxDirs?: number;
}

function samePath(left: string, right: string): boolean {
  const rightAliases = new Set(casePathAliases(right));
  return casePathAliases(left).some((alias) => rightAliases.has(alias));
}

function addSample(samples: string[], value: string): void {
  if (samples.length < 5 && !samples.includes(value)) samples.push(value);
}

/**
 * 把本机 SQLite 中的案件资料导出为案卷根目录的 `_案件元数据.json`。
 * dryRun 只读取和计数，不写任何文件。
 */
export function exportPortableMetadata(options: ExportPortableMetadataOptions = {}): PortableMetadataExportResult {
  const dryRun = options.dryRun === true;
  const ids = options.caseIds?.length ? Array.from(new Set(options.caseIds)) : listCases().map((item) => item.id);
  const result: PortableMetadataExportResult = {
    ok: true,
    dryRun,
    checked: 0,
    written: 0,
    skippedNewer: 0,
    skippedMissing: 0,
    missing: [],
    conflicts: [],
    errors: [],
    samples: []
  };

  for (const id of ids) {
    result.checked += 1;
    const row = getCaseRow(id);
    if (!row) {
      result.errors.push({ caseId: id, message: '案件不存在（可能已移出）' });
      continue;
    }
    const rootPath = path.resolve(row.rootPath);
    let stat: fs.Stats;
    try { stat = fs.statSync(rootPath); } catch {
      result.skippedMissing += 1;
      result.missing.push({ caseId: id, rootPath, message: '案卷目录不存在或未挂载' });
      continue;
    }
    if (!stat.isDirectory()) {
      result.skippedMissing += 1;
      result.missing.push({ caseId: id, rootPath, message: '登记路径不是目录' });
      continue;
    }

    const fileState = portableMetadataFileState(rootPath);
    if (fileState === 'invalid') {
      result.errors.push({ caseId: id, rootPath, message: '现有 _案件元数据.json 无法解析，未覆盖' });
      continue;
    }

    const disk = readPortableCaseMetadata(rootPath);
    const diskPortableId = portableIdFromProfile(disk?.profile);
    let portableId: string;
    if (dryRun) {
      // dryRun 绝不写绑定表：只计算将使用的身份并做只读冲突判断。
      portableId = getPortableId(id) || diskPortableId || id;
      const boundId = getPortableId(id);
      if (boundId && diskPortableId && boundId !== diskPortableId) {
        result.conflicts.push({ caseId: id, rootPath, message: `案卷元数据身份 ${diskPortableId} 与本机绑定 ${boundId} 不一致` });
        continue;
      }
      const other = findCaseByPortableId(portableId);
      if (other && other.caseId !== id) {
        result.conflicts.push({ caseId: id, rootPath, message: `可移植案件身份 ${portableId} 已属于本机案件 ${other.caseId}` });
        continue;
      }
    } else {
      try {
        portableId = ensureCaseIdentityBinding(id, diskPortableId);
      } catch (error) {
        result.conflicts.push({ caseId: id, rootPath, message: error instanceof Error ? error.message : String(error) });
        continue;
      }
    }

    if (disk?.source === 'portable') {
      const diskPortableId = portableIdFromProfile(disk.profile);
      if (diskPortableId && diskPortableId !== portableId) {
        result.conflicts.push({ caseId: id, rootPath, message: `案卷元数据身份 ${diskPortableId} 与本机绑定 ${portableId} 不一致` });
        continue;
      }
      // 另一台电脑写入了更新的资料时，不拿本机较旧的 SQLite 快照覆盖。
      if (disk.updatedAt && row.profile.updatedAt && disk.updatedAt > row.profile.updatedAt) {
        result.skippedNewer += 1;
        continue;
      }
    }

    if (!dryRun) {
      try {
        writePortableCaseMetadata(rootPath, { ...row.profile, caseId: portableId });
      } catch (error) {
        result.errors.push({ caseId: id, rootPath, message: error instanceof Error ? error.message : String(error) });
        continue;
      }
    }
    result.written += 1;
    addSample(result.samples, portableMetadataPath(rootPath));
  }

  return result;
}

function normalizeRoots(roots: string[] | undefined, errors: CaseMetadataIssue[]): string[] {
  const normalized: string[] = [];
  for (const raw of roots || []) {
    const text = String(raw || '').trim();
    if (!text) continue;
    const value = path.resolve(text);
    try {
      if (!fs.statSync(value).isDirectory()) throw new Error('不是目录');
      if (!normalized.some((existing) => samePath(existing, value))) normalized.push(value);
    } catch (error) {
      errors.push({ rootPath: value, message: `重建根目录不可访问：${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return normalized;
}

function discoverMetadataFiles(
  roots: string[],
  maxDepth: number,
  maxDirs: number
): { directories: string[]; truncated: boolean } {
  const directories: string[] = [];
  const visited = new Set<string>();
  const queue = roots.map((root) => ({ dir: root, depth: 0 }));
  let scanned = 0;
  let truncated = false;

  while (queue.length) {
    if (scanned >= maxDirs) { truncated = true; break; }
    const current = queue.shift()!;
    let real: string;
    try { real = fs.realpathSync(current.dir); } catch { continue; }
    if (visited.has(real)) continue;
    visited.add(real);
    scanned += 1;

    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { continue; }

    if (entries.some((entry) => entry.isFile() && entry.name === PORTABLE_METADATA_FILE)) {
      directories.push(real);
      // 案卷根已找到，不再深入它的材料子目录。
      continue;
    }
    if (current.depth >= maxDepth) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      queue.push({ dir: path.join(real, entry.name), depth: current.depth + 1 });
    }
  }
  return { directories, truncated };
}

/**
 * 从案卷元数据重建本机索引：
 * 1) 遍历已登记案件，读当前路径的元数据并绑定/合并；
 * 2) 在给定根目录内有界发现 `_案件元数据.json`，登记缺失案件或重定位已绑定案件。
 * dryRun 不写数据库、不写文件。
 */
export function rebuildPortableMetadata(options: RebuildPortableMetadataOptions = {}): PortableMetadataRebuildResult {
  const dryRun = options.dryRun === true;
  const result: PortableMetadataRebuildResult = {
    ok: true,
    dryRun,
    casesChecked: 0,
    metadataFiles: 0,
    bound: 0,
    created: 0,
    pathUpdated: 0,
    skipped: 0,
    conflicts: [],
    errors: [],
    samples: [],
    roots: []
  };

  const cases = listCases();
  for (const summary of cases) {
    result.casesChecked += 1;
    const row = getCaseRow(summary.id);
    if (!row) continue;
    const rootPath = path.resolve(row.rootPath);
    try {
      if (!fs.statSync(rootPath).isDirectory()) throw new Error('not a directory');
    } catch {
      result.skipped += 1;
      continue;
    }
    const disk = readPortableCaseMetadata(rootPath);
    if (!disk) { result.skipped += 1; continue; }
    const portableId = portableIdFromProfile(disk.profile);
    if (!portableId) {
      result.errors.push({ caseId: summary.id, rootPath, message: '案卷元数据缺少合法 caseId' });
      continue;
    }
    const boundId = getPortableId(summary.id);
    if (boundId && boundId !== portableId) {
      result.conflicts.push({ caseId: summary.id, rootPath, message: `元数据身份 ${portableId} 与本机绑定 ${boundId} 不一致` });
      continue;
    }
    if (!boundId) {
      const other = findCaseByPortableId(portableId);
      if (other && other.caseId !== summary.id) {
        result.conflicts.push({ caseId: summary.id, rootPath, message: `元数据身份 ${portableId} 已属于本机案件 ${other.caseId}` });
        continue;
      }
      if (!dryRun) {
        try { ensureCaseIdentityBinding(summary.id, portableId); }
        catch (error) {
          result.conflicts.push({ caseId: summary.id, rootPath, message: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      result.bound += 1;
    }
    const merged = mergePortableProfile(row.profile, disk.profile);
    merged.caseId = summary.id;
    if (!dryRun) {
      try { saveCaseRow(merged, rootPath, false); }
      catch (error) {
        result.errors.push({ caseId: summary.id, rootPath, message: error instanceof Error ? error.message : String(error) });
        continue;
      }
    }
  }

  const roots = normalizeRoots(options.roots, result.errors);
  result.roots = roots;
  if (roots.length) {
    const maxDepth = Math.max(1, Math.min(12, Math.floor(Number(options.maxDepth ?? 8) || 8)));
    const maxDirs = Math.max(1, Math.min(20000, Math.floor(Number(options.maxDirs ?? 20000) || 20000)));
    const discovered = discoverMetadataFiles(roots, maxDepth, maxDirs);
    if (discovered.truncated) {
      result.errors.push({ message: `重建扫描达到 ${maxDirs} 个目录上限，部分案卷未检查` });
    }
    const seenPortableIds = new Set<string>();
    const currentCases = listCases();
    for (const directory of discovered.directories) {
      if (isPortableExcluded(directory)) continue;
      result.metadataFiles += 1;
      const disk = readPortableCaseMetadata(directory);
      const portableId = portableIdFromProfile(disk?.profile);
      if (!disk || !portableId) {
        result.errors.push({ rootPath: directory, message: '元数据无法解析或缺少合法 caseId' });
        continue;
      }
      if (seenPortableIds.has(portableId)) {
        result.conflicts.push({ rootPath: directory, message: `同一可移植身份 ${portableId} 出现在多个目录` });
        continue;
      }
      seenPortableIds.add(portableId);

      const existing = findCaseByPortableId(portableId);
      const pathAliasMatch = currentCases.find((item) => samePath(item.rootPath, directory));
      const pathChanged = Boolean(existing && !samePath(existing.rootPath, directory));

      if (dryRun) {
        if (existing) {
          if (pathChanged) result.pathUpdated += 1;
          else result.skipped += 1;
        } else if (pathAliasMatch) {
          result.bound += 1;
        } else {
          result.created += 1;
        }
        addSample(result.samples, path.join(directory, PORTABLE_METADATA_FILE));
        continue;
      }

      try {
        const registered = registerExistingCaseFolder({
          rootPath: directory,
          caseName: disk.profile.caseName || path.basename(directory),
          businessCategory: disk.profile.businessCategory || 'civil',
          caseNumber: disk.profile.caseNumber,
          court: disk.profile.court,
          stage: disk.profile.stage,
          notes: disk.profile.notes
        });
        if (registered.existed) {
          if (pathChanged) result.pathUpdated += 1;
          else if (!existing && pathAliasMatch) result.bound += 1;
          else result.skipped += 1;
        } else {
          result.created += 1;
        }
        addSample(result.samples, path.join(directory, PORTABLE_METADATA_FILE));
      } catch (error) {
        result.errors.push({ rootPath: directory, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  return result;
}
