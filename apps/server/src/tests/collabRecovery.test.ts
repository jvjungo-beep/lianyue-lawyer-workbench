import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_LATEST_POINT_LAG_MS,
  RECOVERY_WINDOW_MS,
  assessRecoveryCapacities,
  authorizeExactRotation,
  planRecoveryRotation,
  recoveryArtifactKey
} from '../modules/teamCollab/recovery/index.js';
import { recoveryHash } from '../modules/teamCollab/recovery/hash.js';
import type {
  RecoveryArtifact,
  RecoveryInventory,
  RotationConfirmation,
  RotationPlan
} from '../modules/teamCollab/recovery/types.js';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-10-01T00:00:00.000Z');
const iso = (value: number) => new Date(value).toISOString();

function artifact(id: string, type: RecoveryArtifact['type'], start: number, end: number | null, extra: Partial<RecoveryArtifact> = {}): RecoveryArtifact {
  return {
    objectId: id,
    versionId: `${id}-v1`,
    type,
    clusterId: 'synthetic-cluster',
    databaseMajor: '16',
    timeline: 1,
    startedAt: iso(start),
    completedAt: end === null ? null : iso(end),
    status: end === null ? 'in_progress' : 'completed',
    verification: end === null ? 'pending' : 'verified',
    sizeBytes: 100,
    manifestComplete: true,
    projectOwned: true,
    ...extra
  };
}

function weeklyFixture(weeks = 6): { artifacts: RecoveryArtifact[]; latest: number } {
  const artifacts: RecoveryArtifact[] = [];
  for (let index = 0; index <= weeks; index++) {
    const end = START + index * 7 * DAY;
    artifacts.push(artifact(`full-${index}`, 'physical_full', end - 60 * 60 * 1000, end, {
      weekId: `2026-W${String(index + 1).padStart(2, '0')}`,
      walStartPosition: `0/${index}`
    }));
  }
  for (let index = 0; index < weeks; index++) {
    artifacts.push(artifact(`wal-${index}`, 'wal', START + index * 7 * DAY, START + (index + 1) * 7 * DAY, {
      walStartPosition: `0/${index}`,
      walEndPosition: `0/${index + 1}`
    }));
  }
  return { artifacts, latest: START + weeks * 7 * DAY };
}

function inventory(artifacts: RecoveryArtifact[], latest: number, checkedAt = latest + 30 * 60 * 1000): RecoveryInventory {
  return {
    checkedAt: iso(checkedAt),
    artifacts,
    lastRestoreDrill: { status: 'passed', finishedAt: iso(latest), verifiedThroughAt: iso(latest) }
  };
}

function withWeek(object: RecoveryArtifact, week: number, attempt = 1): RecoveryArtifact {
  return { ...object, weekId: `logical-2026-W${week}`, attempt };
}

function confirmation(plan: RotationPlan, at = Date.parse(plan.generatedAt) + 60 * 1000): RotationConfirmation {
  return {
    confirmed: true,
    statement: 'I_CONFIRM_EXACT_OBJECT_VERSIONS',
    reference: 'synthetic-double-check-001',
    confirmedAt: iso(at),
    expiresAt: iso(at + 10 * 60 * 1000),
    candidateManifestSha256: plan.candidateManifestSha256,
    inventorySha256: plan.inventorySha256
  };
}

test('35 天窗口严格选更早基线；L 滞后恰好 1 小时可接受，超过即停写', () => {
  const fixture = weeklyFixture();
  const target = fixture.latest - RECOVERY_WINDOW_MS;
  assert.equal(fixture.artifacts.find(item => item.objectId === 'full-1')!.completedAt, iso(target));
  const plan = planRecoveryRotation(inventory(fixture.artifacts, fixture.latest));
  assert.equal(plan.evaluation.coverageStatus, 'complete');
  assert.equal(plan.evaluation.startingBaselineId, 'full-0');
  assert.equal(plan.evaluation.actualContinuousStartAt, iso(target));
  assert.equal(plan.evaluation.actualCoverageSeconds, RECOVERY_WINDOW_MS / 1000);
  assert.equal(plan.evaluation.latestPointStale, false);
  assert.equal(plan.evaluation.stopWrites, false);

  const exactLag = planRecoveryRotation(inventory(fixture.artifacts, fixture.latest, fixture.latest + MAX_LATEST_POINT_LAG_MS));
  assert.equal(exactLag.evaluation.latestPointStale, false);
  const overLag = planRecoveryRotation(inventory(fixture.artifacts, fixture.latest, fixture.latest + MAX_LATEST_POINT_LAG_MS + 1));
  assert.equal(overLag.evaluation.latestPointStale, true);
  assert.equal(overLag.evaluation.stopWrites, true);
  assert.equal(overLag.evaluation.rotationFrozen, true);
  assert.deepEqual(overLag.candidates, []);

  const noEarlier = planRecoveryRotation(inventory(fixture.artifacts.filter(item => item.objectId !== 'full-0'), fixture.latest));
  assert.equal(noEarlier.evaluation.coverageStatus, 'gap');
  assert.ok(noEarlier.evaluation.diagnostics.includes('baseline_must_be_strictly_before_window_start'));
  assert.equal(noEarlier.evaluation.actualCoverageSeconds, 0);
});

test('第 7 份全备在窗口起点仍在进行：使用更早完成基线并保护全链', () => {
  const fixture = weeklyFixture();
  const target = fixture.latest - RECOVERY_WINDOW_MS;
  fixture.artifacts = fixture.artifacts.map(item => item.objectId === 'full-1'
    ? { ...item, startedAt: iso(target - 60 * 60 * 1000), completedAt: null, status: 'in_progress' as const, verification: 'pending' as const }
    : item);
  assert.equal(fixture.artifacts.filter(item => item.type === 'physical_full').length, 7);
  const plan = planRecoveryRotation(inventory(fixture.artifacts, fixture.latest));
  assert.equal(plan.evaluation.startingBaselineId, 'full-0');
  assert.equal(plan.evaluation.coverageStatus, 'complete');
  const protectedIds = new Set(plan.evaluation.protectedArtifacts.map(item => item.objectId));
  for (let index = 0; index <= 6; index++) assert.ok(protectedIds.has(`full-${index}`));
  for (let index = 0; index < 6; index++) assert.ok(protectedIds.has(`wal-${index}`));
  assert.ok(plan.evaluation.protectedArtifacts.find(item => item.objectId === 'full-1')!.reasons.includes('pending_or_in_progress'));
  assert.equal(plan.candidates.some(item => item.type === 'physical_full' || item.type === 'wal'), false);
});

test('冷启动如实累计；历史缺段不会被后来的全备重置或掩盖', () => {
  const cold = weeklyFixture(1);
  const coldPlan = planRecoveryRotation(inventory(cold.artifacts, cold.latest));
  assert.equal(coldPlan.evaluation.coverageStatus, 'accumulating');
  assert.equal(coldPlan.evaluation.actualCoverageSeconds, 7 * DAY / 1000);
  assert.equal(coldPlan.evaluation.actualContinuousStartAt, iso(START));
  assert.ok(coldPlan.evaluation.diagnostics.includes('coverage_accumulating'));

  const broken = weeklyFixture();
  broken.artifacts = broken.artifacts.filter(item => item.objectId !== 'wal-2');
  const brokenPlan = planRecoveryRotation(inventory(broken.artifacts, broken.latest));
  assert.equal(brokenPlan.evaluation.latestRecoverableAt, iso(broken.latest), '新基线仍可用于当前最新恢复点');
  assert.equal(brokenPlan.evaluation.stopWrites, false);
  assert.equal(brokenPlan.evaluation.coverageStatus, 'gap');
  assert.equal(brokenPlan.evaluation.rotationFrozen, true);
  assert.ok(brokenPlan.evaluation.gaps.some(gap => gap.reason === 'later_baseline_cannot_hide_historical_gap'));
  assert.deepEqual(brokenPlan.candidates, []);
});

test('跨时间线保留父线、历史文件和子线；历史文件缺失即形成断档并冻结清理', () => {
  const base = Date.parse('2026-12-01T00:00:00.000Z');
  const fork = base + 19 * DAY;
  const latest = fork + 5 * DAY;
  const artifacts: RecoveryArtifact[] = [
    artifact('parent-base', 'physical_full', base - 60 * 60 * 1000, base, { timeline: 1, walStartPosition: '0/A' }),
    artifact('parent-wal', 'wal', base, fork, { timeline: 1, walStartPosition: '0/A', walEndPosition: '0/B' }),
    artifact('timeline-2-history', 'timeline_history', fork, fork, {
      timeline: 2, parentTimeline: 1, forkAt: iso(fork), forkPosition: '0/B'
    }),
    artifact('child-wal', 'wal', fork, latest, { timeline: 2, walStartPosition: '0/B', walEndPosition: '0/C' }),
    artifact('child-base', 'physical_full', fork + DAY, fork + DAY, { timeline: 2, walStartPosition: '0/B' })
  ];
  const complete = planRecoveryRotation(inventory(artifacts, latest));
  assert.equal(complete.evaluation.latestRecoverableAt, iso(latest));
  assert.equal(complete.evaluation.currentTimeline, 2);
  assert.equal(complete.evaluation.latestWalPosition, '0/C');
  assert.equal(complete.evaluation.coverageStatus, 'accumulating');
  const required = new Set(complete.evaluation.protectedArtifacts.map(item => item.objectId));
  assert.ok(required.has('parent-wal'));
  assert.ok(required.has('timeline-2-history'));
  assert.ok(required.has('child-wal'));

  const missing = planRecoveryRotation(inventory(artifacts.filter(item => item.objectId !== 'timeline-2-history'), latest));
  assert.equal(missing.evaluation.latestRecoverableAt, iso(latest));
  assert.equal(missing.evaluation.coverageStatus, 'gap');
  assert.equal(missing.evaluation.rotationFrozen, true);
  assert.deepEqual(missing.candidates, []);
});

test('周配额按类型独立、同周重试不重复计数，失败/待验证与升级保护不被混算', () => {
  const fixture = weeklyFixture();
  const extras: RecoveryArtifact[] = [];
  for (let week = 1; week <= 6; week++) {
    const end = START + week * DAY;
    extras.push(withWeek(artifact(`logical-${week}`, 'logical_export', end - 1000, end), week));
    if (week === 6) {
      extras.push({ ...withWeek(artifact('logical-6-retry', 'logical_export', end, end + 1000), 6, 2) });
    }
  }
  for (let index = 1; index <= 3; index++) {
    extras.push(artifact(`snapshot-${index}`, 'ecs_snapshot', START + index * DAY, START + index * DAY + 1000, { weekId: `snapshot-W${index}` }));
  }
  extras.push(artifact('failed-logical', 'logical_export', START + 8 * DAY, START + 8 * DAY, {
    weekId: 'logical-failed', status: 'failed', verification: 'failed'
  }));
  extras.push(artifact('pending-logical', 'logical_export', START + 9 * DAY, null, { weekId: 'logical-pending' }));
  extras.push(artifact('upgrade-before-change', 'upgrade_protection', START, START + 1000, {
    weekId: 'logical-W1', protectionReasons: ['upgrade'], dependencies: [recoveryArtifactKey(fixture.artifacts.find(item => item.objectId === 'full-0')!)]
  }));
  const plan = planRecoveryRotation(inventory([...fixture.artifacts, ...extras], fixture.latest));
  assert.equal(plan.evaluation.effectiveWeeks.physical_full, 7);
  assert.equal(plan.evaluation.effectiveWeeks.logical_export, 6);
  assert.equal(plan.evaluation.effectiveWeeks.ecs_snapshot, 3);
  const protectedIds = new Set(plan.evaluation.protectedArtifacts.map(item => item.objectId));
  for (const id of ['logical-6-retry', 'logical-5', 'logical-4', 'logical-3', 'snapshot-3', 'snapshot-2', 'pending-logical', 'upgrade-before-change', 'full-0']) {
    assert.ok(protectedIds.has(id), id);
  }
  assert.equal(protectedIds.has('logical-6'), false, '同周旧有效尝试不额外占有效周批次');
  assert.ok(plan.evaluation.protectedArtifacts.find(item => item.objectId === 'upgrade-before-change')!.reasons.includes('upgrade_protection_excluded_from_week_quota'));
  assert.ok(plan.candidates.some(item => item.objectId === 'logical-1'));
  assert.ok(plan.candidates.some(item => item.objectId === 'logical-2'));
  assert.ok(plan.candidates.some(item => item.objectId === 'snapshot-1'));
  assert.ok(plan.candidates.some(item => item.objectId === 'failed-logical'));
  assert.equal(plan.candidates.some(item => item.objectId === 'pending-logical' || item.objectId === 'upgrade-before-change'), false);
});

test('容量未知不按 0，70% 边界与下轮峰值只预警不授权删除', () => {
  const capacities = assessRecoveryCapacities([
    { location: 'exact-70', usedBytes: 70, budgetBytes: 100, nextPeakBytes: 10, owner: 'synthetic-a' },
    { location: 'over-70', usedBytes: 70.01, budgetBytes: 100, nextPeakBytes: 40, owner: 'synthetic-b' },
    { location: 'unknown', usedBytes: null, budgetBytes: null, nextPeakBytes: null, owner: 'synthetic-c' }
  ]);
  assert.equal(capacities[0].alerts.includes('disk_over_70_percent'), false);
  assert.equal(capacities[0].usageRatio, 0.7);
  assert.ok(capacities[1].alerts.includes('disk_over_70_percent'));
  assert.ok(capacities[1].alerts.includes('next_peak_over_budget'));
  assert.equal(capacities[2].usedBytes, null);
  assert.equal(capacities[2].usageRatio, null);
  assert.equal(capacities[2].remainingBytes, null);
  assert.ok(capacities[2].alerts.includes('capacity_unknown'));
  assert.ok(capacities[2].alerts.includes('next_peak_unknown'));

  const fixture = weeklyFixture();
  const logical = Array.from({ length: 6 }, (_, index) =>
    withWeek(artifact(`logical-capacity-${index + 1}`, 'logical_export', START + (index + 1) * DAY, START + (index + 1) * DAY + 1000), index + 1));
  const baseInput = inventory([...fixture.artifacts, ...logical], fixture.latest);
  const withoutCapacity = planRecoveryRotation(baseInput);
  const plan = planRecoveryRotation({ ...baseInput, capacities });
  assert.ok(plan.evaluation.capacities[1].alerts.length > 0);
  assert.deepEqual(plan.candidates, withoutCapacity.candidates, '容量告警本身不得扩大或生成清理范围');
  assert.ok(plan.candidates.some(item => item.objectId === 'logical-capacity-1'));
  assert.equal(plan.mode, 'read_only');
});

test('清理审批绑定固定清单和保护状态；无二次确认、变化、过期或通配符均拒绝', () => {
  const fixture = weeklyFixture();
  const extras: RecoveryArtifact[] = [];
  for (let week = 1; week <= 6; week++) {
    extras.push(withWeek(artifact(`rotate-logical-${week}`, 'logical_export', START + week * DAY, START + week * DAY + 1000), week));
  }
  extras.push(artifact('only-failed-snapshot', 'ecs_snapshot', START + 8 * DAY, START + 8 * DAY, {
    status: 'failed', verification: 'failed', sizeBytes: null
  }));
  const source = inventory([...fixture.artifacts, ...extras], fixture.latest);
  const planned = planRecoveryRotation(source);
  assert.equal(planned.canRequestConfirmation, true);
  assert.equal(planned.candidates.length, 2);
  assert.equal(planned.candidates.some(item => item.objectId === 'only-failed-snapshot'), false, '无同类型有效替代件不得清理');
  assert.ok(planned.evaluation.protectedArtifacts.some(item => item.objectId === 'only-failed-snapshot' && item.reasons.includes('no_valid_alternative_same_type')));
  const approval = confirmation(planned);
  const recheckedLater = planRecoveryRotation({ ...source, checkedAt: iso(Date.parse(source.checkedAt) + 60 * 1000) });
  assert.equal(recheckedLater.inventorySha256, planned.inventorySha256, '仅检查时间前进不应冒充库存变化');
  const authorization = authorizeExactRotation(planned, recheckedLater, approval, iso(Date.parse(approval.confirmedAt) + 1000));
  assert.deepEqual(authorization.exactObjects, planned.candidates.map(item => ({ objectId: item.objectId, versionId: item.versionId })));
  assert.ok(authorization.exactObjects.every(item => !item.objectId.includes('*') && item.versionId.endsWith('-v1')));

  assert.throws(() => authorizeExactRotation(planned, planRecoveryRotation(source), {
    ...approval, confirmed: false
  }, iso(Date.parse(approval.confirmedAt) + 1000)), /二次确认/);
  assert.throws(() => authorizeExactRotation(planned, planRecoveryRotation(source), approval, approval.expiresAt), /过期/);

  const protectionChanged = structuredClone(source);
  protectionChanged.artifacts = protectionChanged.artifacts.map(item => item.objectId === 'full-0'
    ? { ...item, protectionReasons: ['manual_hold'] as const }
    : item);
  const changedProtectionPlan = planRecoveryRotation(protectionChanged);
  assert.equal(changedProtectionPlan.candidateManifestSha256, planned.candidateManifestSha256);
  assert.notEqual(changedProtectionPlan.inventorySha256, planned.inventorySha256);
  assert.throws(() => authorizeExactRotation(planned, changedProtectionPlan, approval, iso(Date.parse(approval.confirmedAt) + 1000)), /库存或保护状态/);

  const manifestChanged = structuredClone(source);
  manifestChanged.artifacts = manifestChanged.artifacts.map(item => item.objectId === 'rotate-logical-1' ? { ...item, sizeBytes: 101 } : item);
  assert.throws(() => authorizeExactRotation(planned, planRecoveryRotation(manifestChanged), approval,
    iso(Date.parse(approval.confirmedAt) + 1000)), /候选对象或版本/);

  const wildcardPlan = structuredClone(planned);
  wildcardPlan.candidates[0].objectId = 'synthetic/prefix/*';
  const manifest = wildcardPlan.candidates.map(candidate => ({
    objectId: candidate.objectId, versionId: candidate.versionId, type: candidate.type,
    sizeBytes: candidate.sizeBytes, reason: candidate.reason, recoveryAfter: candidate.recoveryAfter
  }));
  wildcardPlan.candidateManifestSha256 = recoveryHash(manifest);
  const wildcardApproval = { ...confirmation(wildcardPlan), inventorySha256: planned.inventorySha256 };
  assert.throws(() => authorizeExactRotation(wildcardPlan, wildcardPlan, wildcardApproval,
    iso(Date.parse(wildcardApproval.confirmedAt) + 1000)), /通配符/);
});
