export interface CaseIntakeDraftSnapshot {
  step: number;
  form: Record<string, unknown>;
  partyDrafts: Array<Record<string, unknown>>;
  selectedLawyerIds: string[];
  proceduralTemplateIds: string[];
  createAttempt?: { key: string; operationId: string; state?: 'frozen' | 'unknown' } | null;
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
  createAttempt?: { key: string; operationId: string; state?: 'frozen' | 'unknown' } | null;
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

export function hasCaseIntakeContent(snapshot: CaseIntakeDraftSnapshot): boolean {
  if (snapshot.step > 1 || snapshot.createdCaseId || snapshot.createAttempt || snapshot.partyDrafts.length ||
      snapshot.selectedLawyerIds.length || snapshot.proceduralTemplateIds.length) return true;
  return ['caseName', 'caseNumber', 'court', 'causeOfAction', 'stage', 'attorney', 'ourPartyName', 'oppPartyName', 'caseParentDir', 'saveTargetDir']
    .some(key => typeof snapshot.form[key] === 'string' && snapshot.form[key].trim());
}

export function isCaseCreateResultUnknown(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  return typeof status !== 'number' || status < 400 || status >= 500 || status === 409;
}

export function createCaseIntakeWizardId(): string {
  return `wizard-${crypto.randomUUID()}`;
}

export function summarizeCaseIntakeDraft(wizardId: string, snapshot: CaseIntakeDraftSnapshot, updatedAt: string) {
  const safe = restoreCaseIntakeDraft(snapshot);
  return { ...safe, wizardId, caseName: typeof safe.form.caseName === 'string' && safe.form.caseName.trim() ? safe.form.caseName : '未命名案件', updatedAt };
}
