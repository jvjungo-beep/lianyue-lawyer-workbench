export type RecoveryArtifactType =
  | 'physical_full'
  | 'wal'
  | 'timeline_history'
  | 'logical_export'
  | 'ecs_snapshot'
  | 'upgrade_protection';

export type ProtectionReason =
  | 'upgrade'
  | 'migration'
  | 'restore_drill'
  | 'investigation'
  | 'manual_hold';

export interface RecoveryArtifact {
  objectId: string;
  versionId: string;
  type: RecoveryArtifactType;
  clusterId: string;
  databaseMajor: string;
  timeline: number;
  startedAt: string;
  completedAt: string | null;
  status: 'completed' | 'in_progress' | 'failed';
  verification: 'verified' | 'pending' | 'failed';
  /** Natural-week batch in the caller's Beijing-time scheduler; retries share this value. */
  weekId?: string;
  attempt?: number;
  walStartPosition?: string;
  walEndPosition?: string;
  parentTimeline?: number;
  forkAt?: string;
  forkPosition?: string;
  dependencies?: readonly string[];
  sizeBytes: number | null;
  manifestComplete: boolean;
  projectOwned: boolean;
  protectionReasons?: readonly ProtectionReason[];
}

export interface RecoveryGap {
  from: string;
  to: string;
  reason: string;
  resolved?: boolean;
}

export interface RestoreDrill {
  status: 'passed' | 'failed' | 'unknown';
  finishedAt: string | null;
  verifiedThroughAt: string | null;
}

export interface CapacityInput {
  location: string;
  usedBytes: number | null;
  budgetBytes: number | null;
  nextPeakBytes: number | null;
  owner: string;
}

export interface RecoveryInventory {
  checkedAt: string;
  artifacts: readonly RecoveryArtifact[];
  knownGaps?: readonly RecoveryGap[];
  lastRestoreDrill: RestoreDrill;
  capacities?: readonly CapacityInput[];
}

export interface CapacityAssessment {
  location: string;
  owner: string;
  usedBytes: number | null;
  budgetBytes: number | null;
  nextPeakBytes: number | null;
  remainingBytes: number | null;
  projectedBytes: number | null;
  usageRatio: number | null;
  alerts: string[];
}

export interface ProtectedArtifact {
  objectId: string;
  versionId: string;
  type: RecoveryArtifactType;
  reasons: string[];
}

export interface RecoveryEvaluation {
  checkedAt: string;
  latestRecoverableAt: string | null;
  latestWalPosition: string | null;
  currentTimeline: number | null;
  targetWindowStartAt: string | null;
  actualContinuousStartAt: string | null;
  actualCoverageSeconds: number;
  coverageStatus: 'complete' | 'accumulating' | 'gap' | 'unavailable';
  latestPointStale: boolean;
  stopWrites: boolean;
  rotationFrozen: boolean;
  startingBaselineId: string | null;
  gaps: RecoveryGap[];
  diagnostics: string[];
  protectedArtifacts: ProtectedArtifact[];
  effectiveWeeks: Record<'physical_full' | 'logical_export' | 'ecs_snapshot', number>;
  capacities: CapacityAssessment[];
}

export interface RotationCandidate {
  objectId: string;
  versionId: string;
  type: RecoveryArtifactType;
  weekId: string | null;
  sizeBytes: number | null;
  estimatedReclaimBytes: number | null;
  reclaimStatus: 'known' | 'verify_required';
  reason: string;
  recoveryBefore: { earliest: string | null; latest: string | null };
  recoveryAfter: { earliest: string | null; latest: string | null };
}

export interface RotationPlan {
  schemaVersion: 1;
  mode: 'read_only';
  generatedAt: string;
  candidates: RotationCandidate[];
  blockers: string[];
  canRequestConfirmation: boolean;
  candidateManifestSha256: string;
  inventorySha256: string;
  evaluation: RecoveryEvaluation;
}

export interface RotationConfirmation {
  /** Must be an explicit second confirmation of the displayed exact object versions. */
  confirmed: boolean;
  statement: 'I_CONFIRM_EXACT_OBJECT_VERSIONS';
  reference: string;
  confirmedAt: string;
  expiresAt: string;
  candidateManifestSha256: string;
  inventorySha256: string;
}

/** Authorization data only. This module intentionally has no deletion function. */
export interface ExactRotationAuthorization {
  schemaVersion: 1;
  confirmationReference: string;
  candidateManifestSha256: string;
  inventorySha256: string;
  exactObjects: Array<{ objectId: string; versionId: string }>;
}
