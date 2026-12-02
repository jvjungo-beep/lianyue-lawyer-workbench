import type { CaseBusinessCategory } from '@litigation/shared';

export interface ManualRegistrationItem {
  absPath: string;
  caseName: string;
  category: CaseBusinessCategory;
  reason: string;
  /** 手动勾选登记优先于历史排除标记。 */
  manualOverride: true;
}

/** 手动勾选文件夹直接登记：案件名默认取文件夹名，不调用 AI 分类。 */
export function manualCaseNameFromPath(absPath: string): string {
  const normalized = String(absPath || '').replace(/[\\/]+$/, '');
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] || normalized || '未命名案件';
}

export function buildManualRegistrationItems(
  paths: readonly string[],
  category: CaseBusinessCategory
): ManualRegistrationItem[] {
  const normalizedPaths = paths
    .filter(Boolean)
    .map((item) => {
      const raw = String(item);
      return raw.replace(/[\\/]+$/, '') || raw;
    });
  return Array.from(new Set(normalizedPaths)).map((absPath) => ({
    absPath,
    caseName: manualCaseNameFromPath(absPath),
    category,
    reason: '手动勾选文件夹直接登记（跳过 AI 扫描）',
    manualOverride: true
  }));
}
