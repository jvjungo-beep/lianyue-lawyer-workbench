import type { CaseBusinessCategory, CaseProfile, CaseWorkStatus } from '@litigation/shared';

/** 业务分类对应的默认办理阶段；移出已结案容器或取消结案标记时使用。 */
export const STAGE_BY_CATEGORY: Record<CaseBusinessCategory, string> = {
  civil: '诉讼/仲裁',
  criminal: '刑事程序',
  retainer: '常年法律顾问',
  non_litigation: '专项非诉服务',
  bankruptcy: '破产管理/清算'
};

function pathSegments(casePath: string): string[] {
  return casePath
    .split(/[\\/]/)
    .map((segment) => segment.normalize('NFC').trim())
    .filter(Boolean);
}

/**
 * 仅识别明确的结案目录标记，避免把「冻结案」等案名子串误判为已结案。
 * 母文件夹带有标记时，其下所有子文件夹都继承该标记。
 */
export function hasExplicitClosedCaseMarker(casePath: string): boolean {
  return pathSegments(casePath).some((segment) => {
    if (/【(?:已结|已结案|结案)】|[（(](?:已结|已结案)[）)]/.test(segment)) return true;
    return /^(?:已结案|结案归档|\d{4}年结案归档)$/.test(segment);
  });
}

/** 识别明确的未收案/待收案母文件夹标记，其下所有子文件夹都应处于准备立案而非在办。 */
export function hasExplicitUnacceptedCaseMarker(casePath: string): boolean {
  return pathSegments(casePath).some((segment) =>
    /【(?:未收|未收案|待收|待收案)】|[（(](?:未收|未收案|待收|待收案)[）)]/.test(segment)
    || /^(?:未收案|待收案|\d{4}年未收案)$/.test(segment)
  );
}

/** 识别明确的在办标记；结案/未收案母文件夹标记优先于在办标记。 */
export function hasExplicitActiveCaseMarker(casePath: string): boolean {
  return pathSegments(casePath).some((segment) =>
    /【(?:在办|办理中)】|[（(](?:在办|办理中)[）)]/.test(segment)
    || /^(?:在办|办理中)$/.test(segment)
  );
}

export interface InheritedFolderStatusResult {
  changed: boolean;
  source?: 'closed' | 'unaccepted';
}

/** 正式归档识别规则：只有带归档编号与时间的 archived 才算正式归档。 */
export function isFormallyArchivedProfile(
  profile: Pick<CaseProfile, 'workStatus' | 'archiveNo' | 'archivedAt'> | null | undefined
): boolean {
  return Boolean(profile && profile.workStatus === 'archived' && profile.archiveNo && profile.archivedAt);
}

/**
 * 把母文件夹状态标记应用到案件资料：
 * - 任意祖先目录带明确已结案标记 → 阶段=已结案、状态=结案待归档；
 * - 任意祖先目录带未收案/待收案标记（且不在已结案目录下）→ 状态=准备立案，
 *   若旧状态为已结案则恢复为该分类的默认阶段；
 * - 标记优先于人工状态标记，并清掉已失效的 workStatusManuallySet，
 *   这样移出母文件夹后能按新目录自动恢复在办。
 */
export function applyInheritedFolderStatus(
  profile: CaseProfile,
  rootPath: string
): InheritedFolderStatusResult {
  const closed = hasExplicitClosedCaseMarker(rootPath);
  const unaccepted = !closed && hasExplicitUnacceptedCaseMarker(rootPath);
  if (!closed && !unaccepted) return { changed: false };
  // 已取得正式归档编号与时间的记录保持已归档，不被母文件夹的待归档标记降级。
  const formallyArchived = isFormallyArchivedProfile(profile);
  let changed = false;
  if (closed) {
    if (profile.stage !== '已结案') {
      profile.stage = '已结案';
      changed = true;
    }
    if (!formallyArchived && profile.workStatus !== 'pending_archive') {
      profile.workStatus = 'pending_archive';
      changed = true;
    }
  } else if (!formallyArchived) {
    if (profile.stage === '已结案') {
      profile.stage = STAGE_BY_CATEGORY[profile.businessCategory || 'civil'] || '诉讼/仲裁';
      changed = true;
    }
    if (profile.workStatus !== 'preparing') {
      profile.workStatus = 'preparing';
      changed = true;
    }
  }
  if (profile.workStatusManuallySet && !formallyArchived) {
    profile.workStatusManuallySet = false;
    changed = true;
  }
  return { changed, source: closed ? 'closed' : 'unaccepted' };
}

/** 只读计算母文件夹标记最终决定的状态（不修改传入对象）。 */
export function resolveInheritedFolderStatus(
  profile: Pick<CaseProfile, 'businessCategory' | 'stage' | 'workStatus' | 'workStatusManuallySet' | 'archiveNo' | 'archivedAt'>,
  rootPath: string
): { stage?: string; workStatus?: CaseWorkStatus; source?: 'closed' | 'unaccepted' } {
  if (isFormallyArchivedProfile(profile)) return {};
  const closed = hasExplicitClosedCaseMarker(rootPath);
  if (closed) return { stage: '已结案', workStatus: 'pending_archive', source: 'closed' };
  if (hasExplicitUnacceptedCaseMarker(rootPath)) {
    return {
      ...(profile.stage === '已结案'
        ? { stage: STAGE_BY_CATEGORY[profile.businessCategory || 'civil'] || '诉讼/仲裁' }
        : {}),
      workStatus: 'preparing',
      source: 'unaccepted'
    };
  }
  return {};
}
