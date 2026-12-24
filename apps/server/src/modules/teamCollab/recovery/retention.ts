import { recoveryHash } from './hash.js';
import type {
  CapacityAssessment,
  CapacityInput,
  ProtectedArtifact,
  RecoveryArtifact,
  RecoveryArtifactType,
  RecoveryEvaluation,
  RecoveryGap,
  RecoveryInventory,
  RotationCandidate,
  RotationPlan
} from './types.js';

export const RECOVERY_WINDOW_MS = 35 * 24 * 60 * 60 * 1000;
export const MAX_LATEST_POINT_LAG_MS = 60 * 60 * 1000;
const WEEK_QUOTA = { physical_full: 6, logical_export: 4, ecs_snapshot: 2 } as const;

type WeeklyType = keyof typeof WEEK_QUOTA;

interface ChainState {
  time: number;
  timeline: number;
  position: string;
  used: Set<string>;
  path: string[];
}

interface ChainResult {
  baseline: RecoveryArtifact;
  best: ChainState;
}

export function recoveryArtifactKey(artifact: Pick<RecoveryArtifact, 'objectId' | 'versionId'>): string {
  return `${artifact.objectId}@${artifact.versionId}`;
}

function time(value: string | null | undefined, label: string): number {
  if (!value || !Number.isFinite(Date.parse(value))) throw new Error(`${label} 不是有效时间`);
  return Date.parse(value);
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

function completedAt(artifact: RecoveryArtifact): number {
  return time(artifact.completedAt, `${artifact.objectId}.completedAt`);
}

function valid(artifact: RecoveryArtifact, inventoryMap: Map<string, RecoveryArtifact>): boolean {
  return artifact.status === 'completed' && artifact.verification === 'verified' && artifact.manifestComplete &&
    artifact.projectOwned && artifact.completedAt !== null && artifact.sizeBytes !== null &&
    (artifact.dependencies || []).every(dependency => inventoryMap.has(dependency));
}

function compatible(left: RecoveryArtifact, right: RecoveryArtifact): boolean {
  return left.clusterId === right.clusterId && left.databaseMajor === right.databaseMajor;
}

function dependencySet(artifact: RecoveryArtifact, inventoryMap: Map<string, RecoveryArtifact>): Set<string> | null {
  const result = new Set<string>([recoveryArtifactKey(artifact)]);
  const queue = [...(artifact.dependencies || [])];
  while (queue.length) {
    const key = queue.shift()!;
    if (result.has(key)) continue;
    const dependency = inventoryMap.get(key);
    if (!dependency) return null;
    result.add(key);
    queue.push(...(dependency.dependencies || []));
  }
  return result;
}

function betterChain(candidate: ChainState, current: ChainState | undefined): boolean {
  if (!current || candidate.time !== current.time) return !current || candidate.time > current.time;
  if (candidate.timeline !== current.timeline) return candidate.timeline > current.timeline;
  const candidatePath = [...candidate.path].sort().join('\n');
  return candidatePath < [...current.path].sort().join('\n');
}

/** Follow exact WAL positions and timeline fork points; file age alone never advances L. */
function chainFrom(baseline: RecoveryArtifact, artifacts: readonly RecoveryArtifact[], inventoryMap: Map<string, RecoveryArtifact>): ChainResult | null {
  if (baseline.type !== 'physical_full' || !baseline.walStartPosition) return null;
  const initialDependencies = dependencySet(baseline, inventoryMap);
  if (!initialDependencies) return null;
  const initial: ChainState = {
    time: completedAt(baseline),
    timeline: baseline.timeline,
    position: baseline.walStartPosition,
    used: initialDependencies,
    path: [recoveryArtifactKey(baseline)]
  };
  const queue = [initial];
  const visited = new Set<string>();
  let best: ChainState | undefined;
  while (queue.length) {
    const state = queue.shift()!;
    const key = recoveryHash({
      time: state.time, timeline: state.timeline, position: state.position, used: [...state.used].sort()
    });
    if (visited.has(key)) continue;
    visited.add(key);
    if (betterChain(state, best)) best = state;
    for (const wal of artifacts) {
      if (wal.type !== 'wal' || wal.timeline !== state.timeline || !compatible(baseline, wal) ||
          !valid(wal, inventoryMap) || wal.walStartPosition !== state.position || !wal.walEndPosition) continue;
      const start = time(wal.startedAt, `${wal.objectId}.startedAt`);
      const end = completedAt(wal);
      if (start > state.time || end <= state.time) continue;
      const used = dependencySet(wal, inventoryMap);
      if (!used) continue;
      queue.push({
        time: end,
        timeline: state.timeline,
        position: wal.walEndPosition,
        used: new Set([...state.used, ...used]),
        path: [...state.path, recoveryArtifactKey(wal)]
      });
    }
    for (const history of artifacts) {
      if (history.type !== 'timeline_history' || history.parentTimeline !== state.timeline ||
          !compatible(baseline, history) || !valid(history, inventoryMap) ||
          history.forkPosition !== state.position || !history.forkAt) continue;
      if (time(history.forkAt, `${history.objectId}.forkAt`) !== state.time) continue;
      const used = dependencySet(history, inventoryMap);
      if (!used) continue;
      queue.push({
        time: state.time,
        timeline: history.timeline,
        position: state.position,
        used: new Set([...state.used, ...used]),
        path: [...state.path, recoveryArtifactKey(history)]
      });
    }
  }
  return best ? { baseline, best } : null;
}

function validateInventory(inventory: RecoveryInventory): Map<string, RecoveryArtifact> {
  time(inventory.checkedAt, 'checkedAt');
  const map = new Map<string, RecoveryArtifact>();
  for (const artifact of inventory.artifacts) {
    if (!artifact.objectId || !artifact.versionId || !Number.isInteger(artifact.timeline) || artifact.timeline < 1) {
      throw new Error('备份对象必须有明确 objectId、versionId 和正整数 timeline');
    }
    if (!Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes !== null) throw new Error('备份大小必须为整数或 null');
    if (artifact.sizeBytes !== null && artifact.sizeBytes! < 0) throw new Error('备份大小不能为负数');
    time(artifact.startedAt, `${artifact.objectId}.startedAt`);
    if (artifact.completedAt) time(artifact.completedAt, `${artifact.objectId}.completedAt`);
    const key = recoveryArtifactKey(artifact);
    if (map.has(key)) throw new Error(`备份对象版本重复：${key}`);
    map.set(key, artifact);
  }
  for (const gap of inventory.knownGaps || []) {
    if (time(gap.from, 'gap.from') >= time(gap.to, 'gap.to')) throw new Error('恢复缺口 from 必须早于 to');
  }
  return map;
}

function assessCapacity(input: CapacityInput): CapacityAssessment {
  for (const [label, value] of Object.entries({ usedBytes: input.usedBytes, budgetBytes: input.budgetBytes, nextPeakBytes: input.nextPeakBytes })) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) throw new Error(`${input.location}.${label} 无效`);
  }
  const alerts: string[] = [];
  const usageRatio = input.usedBytes !== null && input.budgetBytes !== null && input.budgetBytes > 0
    ? input.usedBytes / input.budgetBytes
    : null;
  const remainingBytes = input.usedBytes !== null && input.budgetBytes !== null ? input.budgetBytes - input.usedBytes : null;
  const projectedBytes = input.usedBytes !== null && input.nextPeakBytes !== null ? input.usedBytes + input.nextPeakBytes : null;
  if (input.usedBytes === null || input.budgetBytes === null || input.budgetBytes === 0) alerts.push('capacity_unknown');
  if (input.nextPeakBytes === null) alerts.push('next_peak_unknown');
  if (usageRatio !== null && usageRatio > 0.7) alerts.push('disk_over_70_percent');
  if (projectedBytes !== null && input.budgetBytes !== null && projectedBytes > input.budgetBytes) alerts.push('next_peak_over_budget');
  return {
    location: input.location,
    owner: input.owner,
    usedBytes: input.usedBytes,
    budgetBytes: input.budgetBytes,
    nextPeakBytes: input.nextPeakBytes,
    remainingBytes,
    projectedBytes,
    usageRatio,
    alerts
  };
}

interface RetentionResult {
  protectedArtifacts: ProtectedArtifact[];
  candidates: RotationCandidate[];
  effectiveWeeks: Record<WeeklyType, number>;
  dependencyError: boolean;
}

function retention(
  artifacts: readonly RecoveryArtifact[],
  inventoryMap: Map<string, RecoveryArtifact>,
  startChain: ChainResult | null,
  latest: ChainResult | null,
  latestMs: number | null,
  actualStart: string | null,
  rotationFrozen: boolean
): RetentionResult {
  const protectedMap = new Map<string, Set<string>>();
  const protect = (artifact: RecoveryArtifact, reason: string): void => {
    const key = recoveryArtifactKey(artifact);
    const reasons = protectedMap.get(key) || new Set<string>();
    reasons.add(reason);
    protectedMap.set(key, reasons);
  };
  for (const artifact of artifacts) {
    for (const reason of artifact.protectionReasons || []) protect(artifact, reason);
    if (artifact.type === 'upgrade_protection') protect(artifact, 'upgrade_protection_excluded_from_week_quota');
    if (!artifact.projectOwned) protect(artifact, 'unknown_ownership');
    if (!artifact.manifestComplete) protect(artifact, 'missing_manifest');
    if (artifact.status === 'in_progress' || artifact.verification === 'pending') protect(artifact, 'pending_or_in_progress');
    if (rotationFrozen) protect(artifact, 'rotation_frozen');
    if ((artifact.type === 'wal' || artifact.type === 'timeline_history') && latestMs !== null &&
        time(artifact.startedAt, `${artifact.objectId}.startedAt`) >= latestMs &&
        (artifact.status === 'in_progress' || artifact.verification === 'pending')) {
      protect(artifact, 'after_latest_point_inflight');
    }
  }
  const effectiveWeeks: Record<WeeklyType, number> = { physical_full: 0, logical_export: 0, ecs_snapshot: 0 };
  const canonicalWeek = new Set<string>();
  const outsideQuota = new Set<string>();
  for (const type of Object.keys(WEEK_QUOTA) as WeeklyType[]) {
    const validByWeek = new Map<string, RecoveryArtifact[]>();
    for (const artifact of artifacts) {
      if (artifact.type !== type || !valid(artifact, inventoryMap)) continue;
      if (!artifact.weekId) {
        protect(artifact, 'unknown_week_batch');
        continue;
      }
      const group = validByWeek.get(artifact.weekId) || [];
      group.push(artifact);
      validByWeek.set(artifact.weekId, group);
    }
    const effective = [...validByWeek.values()].map(group => [...group].sort((left, right) =>
      completedAt(right) - completedAt(left) || (right.attempt || 0) - (left.attempt || 0) ||
      recoveryArtifactKey(right).localeCompare(recoveryArtifactKey(left)))[0]);
    effective.sort((left, right) => completedAt(right) - completedAt(left) || recoveryArtifactKey(right).localeCompare(recoveryArtifactKey(left)));
    effectiveWeeks[type] = effective.length;
    for (const group of validByWeek.values()) {
      const selected = effective.find(candidate => candidate.weekId === group[0].weekId);
      for (const artifact of group) if (artifact === selected) canonicalWeek.add(recoveryArtifactKey(artifact));
    }
    for (const [index, artifact] of effective.entries()) {
      if (index < WEEK_QUOTA[type]) protect(artifact, `weekly_quota_${type}`);
      else outsideQuota.add(recoveryArtifactKey(artifact));
    }
  }
  if (startChain) {
    protect(startChain.baseline, 'starting_baseline');
    for (const key of startChain.best.used) {
      const artifact = inventoryMap.get(key);
      if (artifact && artifact.type !== 'physical_full') protect(artifact, 'recovery_dependency');
    }
    const baselineMs = completedAt(startChain.baseline);
    for (const artifact of artifacts) {
      if (artifact.type === 'physical_full' && valid(artifact, inventoryMap) && completedAt(artifact) >= baselineMs &&
          (latestMs === null || completedAt(artifact) <= latestMs)) {
        protect(artifact, 'after_starting_baseline_full');
      }
    }
  }
  if (latest) {
    for (const key of latest.best.used) {
      const artifact = inventoryMap.get(key);
      if (artifact) protect(artifact, 'latest_recovery_chain');
    }
  }
  let dependencyError = false;
  const queue = [...protectedMap.keys()];
  const visited = new Set<string>();
  while (queue.length) {
    const key = queue.shift()!;
    if (visited.has(key)) continue;
    visited.add(key);
    const artifact = inventoryMap.get(key);
    if (!artifact) {
      dependencyError = true;
      continue;
    }
    for (const dependency of artifact.dependencies || []) {
      const target = inventoryMap.get(dependency);
      if (!target) {
        dependencyError = true;
        continue;
      }
      if (!protectedMap.has(dependency)) {
        protect(target, 'dependency_of_protected_artifact');
        queue.push(dependency);
      }
    }
  }
  const candidates: RotationCandidate[] = [];
  if (!rotationFrozen && !dependencyError) {
    for (const artifact of artifacts) {
      const key = recoveryArtifactKey(artifact);
      if (protectedMap.has(key)) continue;
      if ((artifact.status === 'failed' || artifact.verification === 'failed') &&
          (artifact.type === 'physical_full' || artifact.type === 'logical_export' || artifact.type === 'ecs_snapshot')) {
        const hasSameTypeAlternative = [...canonicalWeek].some(candidateKey => inventoryMap.get(candidateKey)?.type === artifact.type);
        if (!hasSameTypeAlternative) {
          protect(artifact, 'no_valid_alternative_same_type');
          continue;
        }
      }
      const reason = artifact.status === 'failed' || artifact.verification === 'failed'
        ? 'failed_artifact_not_effective'
        : !canonicalWeek.has(key) && (artifact.type === 'physical_full' || artifact.type === 'logical_export' || artifact.type === 'ecs_snapshot')
          ? 'superseded_same_week_retry'
          : outsideQuota.has(key)
            ? `outside_weekly_quota_${artifact.type}`
            : 'outside_recovery_dependencies';
      candidates.push({
        objectId: artifact.objectId,
        versionId: artifact.versionId,
        type: artifact.type,
        weekId: artifact.weekId || null,
        sizeBytes: artifact.sizeBytes,
        estimatedReclaimBytes: artifact.sizeBytes,
        reclaimStatus: artifact.sizeBytes === null ? 'verify_required' : 'known',
        reason,
        recoveryBefore: { earliest: actualStart, latest: latest ? iso(latest.best.time) : null },
        recoveryAfter: { earliest: actualStart, latest: latest ? iso(latest.best.time) : null }
      });
    }
  }
  candidates.sort((left, right) => left.objectId.localeCompare(right.objectId) || left.versionId.localeCompare(right.versionId));
  const protectedArtifacts = artifacts.filter(artifact => protectedMap.has(recoveryArtifactKey(artifact))).map(artifact => ({
    objectId: artifact.objectId,
    versionId: artifact.versionId,
    type: artifact.type,
    reasons: [...protectedMap.get(recoveryArtifactKey(artifact))!].sort()
  })).sort((left, right) => left.objectId.localeCompare(right.objectId) || left.versionId.localeCompare(right.versionId));
  return { protectedArtifacts, candidates, effectiveWeeks, dependencyError };
}

function evaluate(inventory: RecoveryInventory, inventoryMap: Map<string, RecoveryArtifact>): {
  evaluation: Omit<RecoveryEvaluation, 'protectedArtifacts' | 'effectiveWeeks' | 'capacities'>;
  startChain: ChainResult | null;
  latest: ChainResult | null;
} {
  const checkedMs = time(inventory.checkedAt, 'checkedAt');
  const chains = inventory.artifacts.filter(artifact => artifact.type === 'physical_full' && valid(artifact, inventoryMap) &&
    Boolean(artifact.walStartPosition)).map(artifact => chainFrom(artifact, inventory.artifacts, inventoryMap))
    .filter((chain): chain is ChainResult => Boolean(chain))
    .sort((left, right) => completedAt(left.baseline) - completedAt(right.baseline) ||
      recoveryArtifactKey(left.baseline).localeCompare(recoveryArtifactKey(right.baseline)));
  let latest: ChainResult | null = null;
  for (const chain of chains) {
    if (!latest || chain.best.time > latest.best.time ||
        (chain.best.time === latest.best.time && betterChain(chain.best, latest.best))) latest = chain;
  }
  const latestMs = latest?.best.time ?? null;
  const targetMs = latestMs === null ? null : latestMs - RECOVERY_WINDOW_MS;
  const gaps: RecoveryGap[] = (inventory.knownGaps || []).filter(gap => !gap.resolved).map(gap => ({ ...gap }));
  const diagnostics: string[] = [];
  let startChain: ChainResult | null = null;
  let coverageStatus: RecoveryEvaluation['coverageStatus'] = latest ? 'complete' : 'unavailable';
  let actualStartMs: number | null = null;
  if (latest && targetMs !== null) {
    const before = chains.filter(chain => completedAt(chain.baseline) < targetMs && chain.best.time === latestMs)
      .sort((left, right) => completedAt(right.baseline) - completedAt(left.baseline));
    const first = chains[0];
    if (first && first.best.time < latest.best.time) {
      const gapTo = Math.max(completedAt(latest.baseline), first.best.time + 1);
      gaps.push({ from: iso(first.best.time), to: iso(Math.min(gapTo, latest.best.time)), reason: 'later_baseline_cannot_hide_historical_gap' });
      diagnostics.push('historical_recovery_gap');
    }
    if (before.length) {
      startChain = before[0];
      actualStartMs = targetMs;
    } else if (first && completedAt(first.baseline) > targetMs && first.best.time === latestMs && !gaps.length) {
      startChain = first;
      actualStartMs = completedAt(first.baseline);
      coverageStatus = 'accumulating';
      diagnostics.push('coverage_accumulating');
    } else {
      startChain = latest;
      coverageStatus = 'gap';
      diagnostics.push(completedAt(latest.baseline) === targetMs ? 'baseline_must_be_strictly_before_window_start' : 'no_baseline_covers_window_start');
      actualStartMs = null;
    }
    if (gaps.length) coverageStatus = 'gap';
  }
  const latestPointStale = latestMs === null || checkedMs - latestMs > MAX_LATEST_POINT_LAG_MS || checkedMs < latestMs;
  if (latestMs === null) diagnostics.push('no_verified_recovery_baseline');
  if (checkedMs < (latestMs ?? checkedMs)) diagnostics.push('latest_point_after_check_time');
  else if (latestMs !== null && checkedMs - latestMs > MAX_LATEST_POINT_LAG_MS) diagnostics.push('latest_point_over_one_hour_old');
  const stopWrites = latestMs === null || latestPointStale;
  const rotationFrozen = stopWrites || coverageStatus === 'gap' || coverageStatus === 'unavailable' || gaps.length > 0;
  return {
    evaluation: {
      checkedAt: inventory.checkedAt,
      latestRecoverableAt: latestMs === null ? null : iso(latestMs),
      latestWalPosition: latest?.best.position ?? null,
      currentTimeline: latest?.best.timeline ?? null,
      targetWindowStartAt: targetMs === null ? null : iso(targetMs),
      actualContinuousStartAt: actualStartMs === null ? null : iso(actualStartMs),
      actualCoverageSeconds: actualStartMs === null || latestMs === null ? 0 : Math.max(0, Math.floor((latestMs - actualStartMs) / 1000)),
      coverageStatus,
      latestPointStale,
      stopWrites,
      rotationFrozen,
      startingBaselineId: startChain?.baseline.objectId ?? null,
      gaps: gaps.sort((left, right) => left.from.localeCompare(right.from)),
      diagnostics: [...new Set(diagnostics)].sort()
    },
    startChain,
    latest
  };
}

function inventoryFingerprint(inventory: RecoveryInventory): string {
  return recoveryHash({
    artifacts: [...inventory.artifacts].map(artifact => ({ ...artifact, dependencies: [...(artifact.dependencies || [])].sort() }))
      .sort((left, right) => recoveryArtifactKey(left).localeCompare(recoveryArtifactKey(right))),
    knownGaps: [...(inventory.knownGaps || [])].sort((left, right) => left.from.localeCompare(right.from)),
    lastRestoreDrill: inventory.lastRestoreDrill,
    capacities: [...(inventory.capacities || [])].sort((left, right) => left.location.localeCompare(right.location))
  });
}

export function planRecoveryRotation(inventory: RecoveryInventory): RotationPlan {
  const inventoryMap = validateInventory(inventory);
  const { evaluation: partial, startChain, latest } = evaluate(inventory, inventoryMap);
  const retained = retention(inventory.artifacts, inventoryMap, startChain, latest,
    latest?.best.time ?? null, partial.actualContinuousStartAt, partial.rotationFrozen);
  const diagnostics = [...partial.diagnostics];
  if (retained.dependencyError) diagnostics.push('protected_artifact_dependency_missing');
  const drill = inventory.lastRestoreDrill;
  const drillValid = drill.status === 'passed' && drill.finishedAt !== null && drill.verifiedThroughAt !== null &&
    time(drill.finishedAt, 'drill.finishedAt') <= time(inventory.checkedAt, 'checkedAt');
  if (!drillValid) diagnostics.push('no_valid_restore_drill');
  const evaluation: RecoveryEvaluation = {
    ...partial,
    diagnostics: [...new Set(diagnostics)].sort(),
    rotationFrozen: partial.rotationFrozen || retained.dependencyError,
    protectedArtifacts: retained.protectedArtifacts,
    effectiveWeeks: retained.effectiveWeeks,
    capacities: (inventory.capacities || []).map(assessCapacity)
  };
  const blockers = [...evaluation.diagnostics];
  if (evaluation.rotationFrozen && !blockers.includes('rotation_frozen')) blockers.push('rotation_frozen');
  const candidateManifest = retained.candidates.map(candidate => ({
    objectId: candidate.objectId,
    versionId: candidate.versionId,
    type: candidate.type,
    sizeBytes: candidate.sizeBytes,
    reason: candidate.reason,
    recoveryAfter: candidate.recoveryAfter
  }));
  return {
    schemaVersion: 1,
    mode: 'read_only',
    generatedAt: inventory.checkedAt,
    candidates: retained.candidates,
    blockers: [...new Set(blockers)].sort(),
    canRequestConfirmation: retained.candidates.length > 0 && evaluation.diagnostics.length === 0 && !evaluation.rotationFrozen,
    candidateManifestSha256: recoveryHash(candidateManifest),
    inventorySha256: inventoryFingerprint(inventory),
    evaluation
  };
}

export function assessRecoveryCapacities(capacities: readonly CapacityInput[]): CapacityAssessment[] {
  return capacities.map(assessCapacity);
}

export type { RecoveryArtifactType };
