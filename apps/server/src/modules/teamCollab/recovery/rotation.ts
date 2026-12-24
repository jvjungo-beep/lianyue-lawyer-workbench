import type {
  ExactRotationAuthorization,
  RotationConfirmation,
  RotationPlan
} from './types.js';

function timestamp(value: string, label: string): number {
  if (!Number.isFinite(Date.parse(value))) throw new Error(`${label} 不是有效时间`);
  return Date.parse(value);
}

function exactIdentifier(value: string): boolean {
  return value.length > 0 && !/[*?[\]]/.test(value) && value !== '.' && value !== '..';
}

/**
 * Revalidate a fixed candidate manifest immediately before a separate, exact-version
 * executor consumes it. This function returns data only and never deletes anything.
 */
export function authorizeExactRotation(
  planned: RotationPlan,
  current: RotationPlan,
  confirmation: RotationConfirmation,
  executionAt: string
): ExactRotationAuthorization {
  if (planned.mode !== 'read_only' || current.mode !== 'read_only') throw new Error('轮换计划必须是只读模式');
  if (!confirmation.confirmed || confirmation.statement !== 'I_CONFIRM_EXACT_OBJECT_VERSIONS' || !confirmation.reference.trim()) {
    throw new Error('没有针对固定对象清单的有效二次确认，拒绝执行');
  }
  const confirmedAt = timestamp(confirmation.confirmedAt, 'confirmedAt');
  const expiresAt = timestamp(confirmation.expiresAt, 'expiresAt');
  const now = timestamp(executionAt, 'executionAt');
  if (confirmedAt < timestamp(planned.generatedAt, 'planned.generatedAt') || expiresAt <= confirmedAt || now < confirmedAt || now >= expiresAt) {
    throw new Error('二次确认已过期或尚未生效，拒绝执行');
  }
  if (!planned.candidates.length || !planned.canRequestConfirmation || planned.blockers.length ||
      !current.canRequestConfirmation || current.blockers.length) {
    throw new Error('恢复链、保护状态或恢复证据不满足清理条件，拒绝执行');
  }
  if (confirmation.candidateManifestSha256 !== planned.candidateManifestSha256 ||
      confirmation.inventorySha256 !== planned.inventorySha256) {
    throw new Error('确认凭证与固定清单不匹配，拒绝执行');
  }
  if (current.candidateManifestSha256 !== planned.candidateManifestSha256) {
    throw new Error('候选对象或版本已变化，必须重新展示并二次确认');
  }
  if (current.inventorySha256 !== planned.inventorySha256) {
    throw new Error('库存或保护状态已变化，必须重新盘点并二次确认');
  }
  const exactObjects = planned.candidates.map(candidate => ({ objectId: candidate.objectId, versionId: candidate.versionId }));
  if (exactObjects.some(item => !exactIdentifier(item.objectId) || !exactIdentifier(item.versionId))) {
    throw new Error('对象标识含通配符或不是确切版本，拒绝执行');
  }
  return {
    schemaVersion: 1,
    confirmationReference: confirmation.reference,
    candidateManifestSha256: planned.candidateManifestSha256,
    inventorySha256: planned.inventorySha256,
    exactObjects
  };
}
