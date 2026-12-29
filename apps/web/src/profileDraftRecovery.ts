import type { CaseProfile } from '@litigation/shared';
import type { CaseProfileDraft, ProfileEditableField } from './caseProfileAutoSave';

export interface ProfileDraftRecovery {
  caseId: string;
  baseUpdatedAt: string;
  baseValues: Partial<CaseProfile>;
  dirtyFields: ProfileEditableField[];
  rawValues: CaseProfileDraft;
  revision: number;
  pendingPatch?: Partial<CaseProfile>;
}

export function captureProfileDraft(input: {
  caseId: string;
  baseline: CaseProfile;
  draft: CaseProfileDraft;
  dirtyFields: Iterable<ProfileEditableField>;
  pendingPatch?: Partial<CaseProfile>;
  revision?: number;
}): ProfileDraftRecovery {
  const dirtyFields = Array.from(input.dirtyFields);
  return {
    caseId: input.caseId,
    baseUpdatedAt: input.baseline.updatedAt,
    baseValues: Object.fromEntries(dirtyFields.map((field) => [field, input.baseline[field]])),
    dirtyFields,
    rawValues: { ...input.draft },
    revision: input.revision || 1,
    ...(input.pendingPatch ? { pendingPatch: input.pendingPatch } : {})
  };
}

export function compareProfileRecovery(current: CaseProfile, recovery: ProfileDraftRecovery): Record<string, 'applied' | 'local' | 'conflict'> {
  const result: Record<string, 'applied' | 'local' | 'conflict'> = {};
  for (const field of recovery.dirtyFields) {
    const currentValue = JSON.stringify(current[field]);
    const baseValue = JSON.stringify(recovery.baseValues[field]);
    const submitted = recovery.pendingPatch?.[field];
    const localValue = JSON.stringify(submitted === undefined ? recovery.rawValues[field] : submitted);
    if (submitted !== undefined && currentValue === JSON.stringify(submitted)) result[field] = 'applied';
    else if (currentValue === baseValue) result[field] = 'local';
    else if (currentValue !== localValue) result[field] = 'conflict';
    else result[field] = 'local';
  }
  return result;
}
