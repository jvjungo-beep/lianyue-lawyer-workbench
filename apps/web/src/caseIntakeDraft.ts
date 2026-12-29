export interface CaseIntakeDraftSnapshot {
  step: number;
  form: Record<string, unknown>;
  partyDrafts: Array<Record<string, unknown>>;
  selectedLawyerIds: string[];
  proceduralTemplateIds: string[];
  createAttempt?: { key: string; operationId: string } | null;
  createdCaseId?: string;
}

const EXCLUDED_FORM_KEYS = new Set([
  'groupConfirmed', 'formReviewed', 'finalFormConfirmed', 'testNote', 'clientMatch', 'clientReference',
  'conflictEvidence', 'conflictCleared', 'duplicateEvidence', 'duplicateOutcome', 'existingProjectId',
  'legalAidEvidence', 'profileSyncEnabled'
]);

export function createCaseIntakeDraftSnapshot(input: {
  step: number;
  form: Record<string, unknown>;
  partyDrafts?: Array<Record<string, unknown>>;
  selectedLawyerIds?: string[];
  proceduralTemplateIds?: string[];
  createAttempt?: { key: string; operationId: string } | null;
  createdCaseId?: string;
}): CaseIntakeDraftSnapshot {
  return {
    step: Math.max(1, Math.min(3, Math.floor(input.step))),
    form: Object.fromEntries(Object.entries(input.form).filter(([key]) => !EXCLUDED_FORM_KEYS.has(key))),
    partyDrafts: input.partyDrafts ? JSON.parse(JSON.stringify(input.partyDrafts)) as Array<Record<string, unknown>> : [],
    selectedLawyerIds: [...(input.selectedLawyerIds || [])],
    proceduralTemplateIds: [...(input.proceduralTemplateIds || [])],
    ...(input.createAttempt ? { createAttempt: { ...input.createAttempt } } : {}),
    ...(input.createdCaseId ? { createdCaseId: input.createdCaseId } : {})
  };
}

export function restoreCaseIntakeDraft(snapshot: CaseIntakeDraftSnapshot): CaseIntakeDraftSnapshot {
  return createCaseIntakeDraftSnapshot(snapshot);
}
