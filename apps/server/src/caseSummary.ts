import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseProfile, CaseWorkStatus } from '@litigation/shared';
import { hasNotACaseMarker, mergePortableProfile, readPortableCaseMetadata } from './casePortableMetadata.js';
import {
  hasExplicitClosedCaseMarker,
  hasExplicitUnacceptedCaseMarker,
  resolveInheritedFolderStatus
} from './caseFolderMarkers.js';

export { hasExplicitClosedCaseMarker, hasExplicitUnacceptedCaseMarker } from './caseFolderMarkers.js';

export const WORK_STATUS_LABELS: Record<CaseWorkStatus, string> = {
  preparing: '准备立案',
  active: '在办',
  pending_archive: '结案待归档',
  archived: '已归档'
};

export function normalizeWorkStatus(profile: Pick<CaseProfile, 'workStatus' | 'stage'>): CaseWorkStatus {
  if (
    profile.workStatus === 'preparing' ||
    profile.workStatus === 'active' ||
    profile.workStatus === 'pending_archive' ||
    profile.workStatus === 'archived'
  ) {
    return profile.workStatus;
  }
  return profile.stage === '已结案' ? 'pending_archive' : 'active';
}

export function isClosedCaseName(casePath: string): boolean {
  // 先剔除明确否定的表述，再检查任一路径段；同时兼容 POSIX 与 Windows 路径。
  const negated = /(?:尚未|并未|仍未|未|待|并非|不是|不代表|不等于|不能认定为?|不可认定为?|避免|防止|不予|不宜)[^，。；;、/\\]{0,10}?结案/g;
  return casePath.split(/[\\/]/).some((segment) => /结案/.test(segment.replace(negated, '')));
}

export function resolveWorkStatusForPath(
  profile: Pick<CaseProfile, 'businessCategory' | 'workStatus' | 'stage' | 'workStatusManuallySet' | 'archiveNo' | 'archivedAt'>,
  rootPath: string
): CaseWorkStatus {
  // 正式归档（编号+时间齐全）不被母文件夹标记或普通结案路径降级。
  if (profile.workStatus === 'archived' && profile.archiveNo && profile.archivedAt) return 'archived';
  // 母文件夹的明确标记优先于人工状态标记与磁盘旧状态，避免已结案/未收案子文件夹被当作在办。
  if (hasExplicitClosedCaseMarker(rootPath)) return 'pending_archive';
  if (hasExplicitUnacceptedCaseMarker(rootPath)) return 'preparing';
  const current = normalizeWorkStatus(profile);
  if (current !== 'archived' && !profile.workStatusManuallySet && isClosedCaseName(rootPath)) {
    return 'pending_archive';
  }
  return current;
}

/**
 * 案卷内可移植元数据/旧 case_profile.json 优先于 SQLite 镜像。
 * 同时合并状态、分类、承办人、排除等字段，作为跨机同步的唯一事实入口。
 */

export function resolveStoredCaseProfile(
  profile: CaseProfile, rootPath: string, disk = readPortableCaseMetadata(rootPath)
): CaseProfile {
  const merged = mergePortableProfile(profile, disk?.profile);
  // 旧案卷可能只有 _并非案件项目.md，没有元数据 JSON。
  if (!disk && hasNotACaseMarker(rootPath)) merged.excluded = true;
  // 母文件夹的明确结案/未收案标记优先于磁盘旧元数据和人工状态：
  // 已结案目录下所有子文件夹阶段为已结案、状态为结案待归档；未收案目录下所有子文件夹为准备立案。
  // 明确否定的「未结案/待结案」及普通案名子串不受影响。
  const formallyArchived = merged.workStatus === 'archived' && Boolean(merged.archiveNo && merged.archivedAt);
  const inherited = resolveInheritedFolderStatus(merged, rootPath);
  if (inherited.stage && !formallyArchived) merged.stage = inherited.stage;
  if (inherited.workStatus && !formallyArchived) merged.workStatus = inherited.workStatus;
  if (inherited.source && !formallyArchived) merged.workStatusManuallySet = false;
  const resolved = resolveWorkStatusForPath(merged, rootPath);
  // 只有带正式归档编号与时间的记录才保留 archived；旧按钮遗留的误标仍只读恢复为待归档。
  merged.workStatus = resolved === 'archived' && !(merged.archiveNo && merged.archivedAt) ? 'pending_archive' : resolved;
  return merged;
}

/** 兼容旧调用：只返回状态，但读取的仍是同一份可移植元数据。 */
export function resolveStoredWorkStatus(
  profile: Pick<CaseProfile, 'businessCategory' | 'workStatus' | 'stage' | 'workStatusManuallySet' | 'archiveNo' | 'archivedAt'>,
  rootPath: string
): CaseWorkStatus {
  let merged = { ...profile };
  const disk = readPortableCaseMetadata(rootPath);
  if (disk?.profile) {
    const diskStatus = ['preparing', 'active', 'pending_archive', 'archived'].includes(disk.profile.workStatus || '')
      ? disk.profile.workStatus
      : undefined;
    merged = {
      ...merged,
      ...(diskStatus ? { workStatus: diskStatus } : {}),
      ...(typeof disk.profile.workStatusManuallySet === 'boolean'
        ? { workStatusManuallySet: disk.profile.workStatusManuallySet }
        : {})
    };
  }
  const resolved = resolveWorkStatusForPath(merged, rootPath);
  return resolved === 'archived' && !(merged.archiveNo && merged.archivedAt) ? 'pending_archive' : resolved;
}

function cleanValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function writeCaseSummaryFields(rootPath: string, fields: Record<string, string>): void {
  const summaryPath = path.join(rootPath, '_案件摘要.md');
  let body = '';
  try { body = fs.readFileSync(summaryPath, 'utf-8'); } catch { /* Create a new summary. */ }
  const output = formatCaseSummary(body, fields);
  const temporaryPath = path.join(rootPath, `.case-summary-${process.pid}-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporaryPath, output, 'utf-8');
    fs.renameSync(temporaryPath, summaryPath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function formatCaseSummary(body: string, fields: Record<string, string>): string {
  const match = body.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/);
  const existingLines = match ? match[1].split(/\r?\n/) : [];
  const remainingBody = match ? match[2] : body;
  const updates = new Map(Object.entries(fields).map(([key, value]) => [key, cleanValue(value)]));
  const written = new Set<string>();
  const lines: string[] = [];
  for (const line of existingLines) {
    const field = line.match(/^([^:#]+?)\s*[:：]/)?.[1]?.trim();
    if (field && updates.has(field)) {
      if (!written.has(field)) {
        lines.push(`${field}: ${updates.get(field)}`);
        written.add(field);
      }
    } else {
      lines.push(line);
    }
  }
  for (const [key, value] of updates) {
    if (!written.has(key)) lines.push(`${key}: ${value}`);
  }
  return `---\n${lines.join('\n')}\n---\n${remainingBody}`;
}

export function syncCaseProfileToSummary(rootPath: string, profile: CaseProfile): void {
  writeCaseSummaryFields(rootPath, caseSummaryFields(profile));
}

export function caseSummaryFields(profile: CaseProfile): Record<string, string> {
  const workStatus = normalizeWorkStatus(profile);
  return {
    案件名称: profile.caseName,
    案号: profile.caseNumber,
    办案机关: profile.court,
    ...(profile.closedDate !== undefined ? { 结案日期: profile.closedDate } : {}),
    案由: profile.causeOfAction,
    阶段: profile.stage,
    承办律师: profile.attorney || '',
    工作状态: WORK_STATUS_LABELS[workStatus],
    是否结案: workStatus === 'pending_archive' || workStatus === 'archived' ? 'true' : 'false',
    是否排除: profile.excluded ? 'true' : 'false'
  };
}
