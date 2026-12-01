export interface BusinessControlPreviewRequest {
  sourcePath: string;
  caseOverrides?: Record<string, string>;
  includePast?: boolean;
}

export function normalizeBusinessControlOverrides(input: Record<string, string> | undefined): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(input || {})) {
    const key = rawKey.trim();
    const value = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!key || !value) continue;
    normalized[key] = value;
  }
  return Object.fromEntries(Object.entries(normalized).sort(([left], [right]) => left.localeCompare(right)));
}

export function businessControlRequestKey(input: BusinessControlPreviewRequest): string {
  return JSON.stringify({
    sourcePath: input.sourcePath.trim(),
    caseOverrides: normalizeBusinessControlOverrides(input.caseOverrides),
    includePast: Boolean(input.includePast)
  });
}

export function shouldAcceptBusinessControlPreview(input: {
  responseSequence: number;
  activeSequence: number;
  responseKey: string;
  activeKey: string;
}): boolean {
  return input.responseSequence === input.activeSequence && input.responseKey === input.activeKey;
}
