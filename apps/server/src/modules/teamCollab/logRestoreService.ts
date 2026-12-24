import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CaseLogVersion, CollabConfirmation, LogRestorePreview } from '@litigation/shared';
import { digestCollabContent, digestCollabLogVersion } from '@litigation/shared';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { memberLogConfirmationBody } from './memberConfirmation.js';
import { portableCase } from './cases.js';
import { verifiedBackupForRestore } from './logBackupRuntime.js';
import { remoteCollabRequest, RemoteCollabError, submitRemoteOperation } from './remoteClient.js';
import { createCollabJob, ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { listLocalLogVersions, restoreLocalLogVersionInTx } from './localLogVersions.js';

function requireConfig() {
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  return config;
}

async function remoteVersions(workspaceId: string, caseId: string, logId: string): Promise<CaseLogVersion[]> {
  const config = requireConfig();
  const response = await remoteCollabRequest<{ versions?: CaseLogVersion[] } | CaseLogVersion[]>(config, {
    method: 'GET',
    path: `/v1/workspaces/${encodeURIComponent(workspaceId)}/logs/${encodeURIComponent(logId)}/versions?portableCaseId=${encodeURIComponent(caseId)}`
  });
  const versions = Array.isArray(response) ? response : response.versions || [];
  return versions.map(version => {
    const raw = version as CaseLogVersion & { logDate?: string; sourceDigest?: string; content: string | null };
    const date = String(raw.logDate || raw.date);
    const content = raw.content || '';
    return {
      ...raw,
      logId,
      date,
      content,
      digest: raw.digest || raw.sourceDigest || digestCollabLogVersion(date, content)
    };
  });
}

function makePreview(
  caseId: string | null,
  logId: string,
  sourceRevision: number,
  expectedRevision: number,
  versions: CaseLogVersion[]
): LogRestorePreview {
  const source = versions.find(item => item.revision === sourceRevision && !item.deleted);
  const current = versions.find(item => item.revision === expectedRevision);
  if (!source) throw new Error('来源版本不存在或是删除标记');
  if (!current || current.revision !== Math.max(...versions.map(item => item.revision))) {
    throw new Error('当前版本已变化，请重新读取历史');
  }
  const changedFields: LogRestorePreview['changedFields'] = [];
  if (source.date !== current.date) changedFields.push('date');
  if (source.content !== current.content) changedFields.push('content');
  if (current.deleted) changedFields.push('deleted');
  if (!changedFields.length) throw new Error('当前内容已与来源版本一致，无需回退');
  return {
    previewId: randomUUID(), scope: collabMode() === 'remote' ? 'team' : 'private', caseId, logId,
    sourceRevision, sourceDigest: source.digest, expectedRevision, currentDeleted: current.deleted,
    source: { date: source.date, content: source.content, revision: source.revision, createdAt: source.createdAt },
    current: { date: current.date, content: current.content, revision: current.revision, deleted: current.deleted, createdAt: current.createdAt },
    changedFields,
    requiresDeletedConfirmation: current.deleted,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString()
  };
}

function assertBackupSourceMatchesAuthority(
  db: DatabaseSync,
  input: { backupId: string; caseId: string | null; logId: string; sourceRevision: number },
  authority: CaseLogVersion[]
): void {
  const pack = verifiedBackupForRestore(input.backupId);
  const expectedSource = collabMode() === 'remote' ? 'team' : 'private';
  if (pack.source !== expectedSource) throw new Error('备份来源与当前存储模式不一致');
  const log = pack.logs.find(item => item.logId === input.logId);
  const source = log?.versions.find(item => item.revision === input.sourceRevision && !item.deleted);
  const current = authority.find(item => item.revision === input.sourceRevision && !item.deleted);
  if (!log || !source || !current || log.caseId !== current.caseId || source.date !== current.date
    || source.content !== current.content || source.deleted !== current.deleted) {
    throw new Error('备份来源与当前权威版本不一致，禁止生成恢复预览');
  }
  if (input.caseId) {
    const expectedCase = pack.source === 'team' ? portableCase(input.caseId) : input.caseId;
    if (!pack.caseIds.includes(expectedCase)) throw new Error('备份包不包含当前案件范围');
  } else if (!pack.unassignedLogIds.includes(input.logId)) throw new Error('备份包不包含该未委托日志');
  if (pack.source === 'team') {
    const config = requireConfig();
    const state = db.prepare('SELECT epoch,authz_version FROM remote_sync_state WHERE instance_key=?')
      .get(`${config.workspaceId}:${config.memberUuid}`) as { epoch: number; authz_version: number } | undefined;
    if (pack.subjectId !== config.memberUuid || !pack.team || pack.team.workspaceId !== config.workspaceId
      || !state || pack.team.epoch !== Number(state.epoch) || pack.team.authzVersion !== Number(state.authz_version)) {
      throw new Error('备份主体、工作区、代次或授权版本已变化，请重新验包');
    }
  }
}

export async function createLogRestorePreview(
  db: DatabaseSync,
  input: { caseId: string | null; logId: string; sourceRevision: number; expectedRevision: number; backupId?: string }
): Promise<LogRestorePreview> {
  ensureCollabLocalSchema(db);
  if (collabMode() !== 'remote') {
    const outboxTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='team_log_outbox'").get();
    const shared = outboxTable ? db.prepare('SELECT 1 FROM team_log_outbox WHERE log_id=? LIMIT 1').get(input.logId) : null;
    if (shared) throw new Error('该日志已进入旧团队共享，不能通过私有入口回退');
  }
  const config = collabMode() === 'remote' ? requireConfig() : null;
  const versions = config
    ? await remoteVersions(config.workspaceId, input.caseId ? portableCase(input.caseId) : '', input.logId)
    : listLocalLogVersions(db, input.caseId, input.logId);
  if (input.backupId) assertBackupSourceMatchesAuthority(db, {
    backupId: input.backupId, caseId: input.caseId, logId: input.logId, sourceRevision: input.sourceRevision
  }, versions);
  const preview = makePreview(input.caseId, input.logId, input.sourceRevision, input.expectedRevision, versions);
  if (input.backupId) preview.backupId = input.backupId;
  const ownerKey = config?.memberUuid || versions[0]?.authorId || versions[0]?.authorName || 'local:default';
  createCollabJob(db, {
    jobId: preview.previewId,
    operationId: `preview:${preview.previewId}`,
    ownerKey,
    kind: 'log-restore-preview',
    plan: { preview, ownerKey }
  });
  return preview;
}

function readPreview(db: DatabaseSync, previewId: string): { preview: LogRestorePreview; ownerKey: string } {
  const row = db.prepare("SELECT * FROM collab_jobs WHERE job_id=? AND kind='log-restore-preview'").get(previewId) as
    { plan_json: string; owner_key: string } | undefined;
  if (!row) throw new Error('回退预览不存在');
  const plan = JSON.parse(row.plan_json) as { preview: LogRestorePreview; ownerKey: string };
  if (plan.preview.previewId !== previewId || plan.ownerKey !== row.owner_key) throw new Error('回退预览绑定异常');
  return plan;
}

export async function confirmLogRestore(
  db: DatabaseSync,
  input: { previewId: string; operationId: string; reason: string; userConfirmed: boolean }
): Promise<CollabConfirmation> {
  if (!input.userConfirmed) throw new Error('必须完成实际二次确认');
  if (!input.reason.trim()) throw new Error('回退原因不能为空');
  const { preview, ownerKey } = readPreview(db, input.previewId);
  if (Date.parse(preview.expiresAt) <= Date.now()) throw new Error('回退预览已过期，请重新核对');
  if (collabMode() === 'remote' && preview.currentDeleted) {
    const config = requireConfig();
    const status = db.prepare('SELECT epoch,authz_version FROM remote_sync_state WHERE instance_key=?')
      .get(`${config.workspaceId}:${config.memberUuid}`) as { epoch: number; authz_version: number } | undefined;
    if (!status) throw new Error('本机缺少中央代次或授权版本，请先同步');
    const requestOperationId = `${input.operationId}:confirmation`;
    const body = memberLogConfirmationBody(config, {
      requestOperationId,
      targetOperationId: input.operationId,
      action: 'restore_log',
      logId: preview.logId,
      expectedRevision: preview.expectedRevision,
      epoch: Number(status.epoch),
      authzVersion: Number(status.authz_version),
      reason: input.reason,
      sourceRevision: preview.sourceRevision,
      sourceDigest: preview.sourceDigest
    });
    const receipt = await submitRemoteOperation(db, {
      action: 'restore_deleted', targetId: preview.logId, method: 'POST',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/confirmations`,
      operationId: requestOperationId, epoch: Number(status.epoch), body
    });
    return {
      confirmationId: receipt.objectId,
      workspaceId: config.workspaceId,
      operationId: input.operationId,
      action: 'restore_deleted',
      targetIds: [preview.logId], expectedRevisions: [preview.expectedRevision], expiresAt: preview.expiresAt
    };
  }
  return writeCollabLocalTransaction(db, () => {
    const confirmationId = randomUUID();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    db.prepare(`INSERT INTO collab_confirmations
      (confirmation_id,owner_key,operation_id,action,target_json,expires_at,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(confirmationId, ownerKey, input.operationId,
        preview.currentDeleted ? 'restore_deleted' : 'restore_version',
        JSON.stringify({ preview, reason: input.reason, digest: digestCollabContent({ preview, reason: input.reason }) }), expiresAt, now);
    return {
      confirmationId, workspaceId: 'local', operationId: input.operationId,
      action: preview.currentDeleted ? 'restore_deleted' : 'restore_version',
      targetIds: [preview.logId], expectedRevisions: [preview.expectedRevision], expiresAt
    };
  });
}

export async function restoreLogVersion(
  db: DatabaseSync,
  input: {
    previewId: string; operationId: string; sourceRevision: number; expectedRevision: number;
    reason: string; confirmationId?: string;
  }
): Promise<{ state: 'committed'; scope: 'private' | 'team'; operationId: string; revision?: number }> {
  const existing = db.prepare('SELECT * FROM local_log_receipts WHERE operation_id=?').get(input.operationId) as
    { revision: number } | undefined;
  if (existing) return { state: 'committed', scope: 'private', operationId: input.operationId, revision: Number(existing.revision) };
  const { preview, ownerKey } = readPreview(db, input.previewId);
  if (Date.parse(preview.expiresAt) <= Date.now()) throw new Error('回退预览已过期，请重新核对');
  if (preview.sourceRevision !== input.sourceRevision || preview.expectedRevision !== input.expectedRevision) {
    throw new Error('提交版本与预览不一致');
  }
  if (collabMode() === 'remote') {
    const config = requireConfig();
    const state = db.prepare('SELECT epoch,authz_version FROM remote_sync_state WHERE instance_key=?')
      .get(`${config.workspaceId}:${config.memberUuid}`) as { epoch: number; authz_version: number } | undefined;
    if (!state) throw new Error('本机缺少中央代次或授权版本，请先同步');
    if (preview.currentDeleted && !input.confirmationId) throw new Error('已删恢复缺少一次性确认');
    await submitRemoteOperation(db, {
      action: 'log.restore', targetId: preview.logId, method: 'POST',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/logs/${encodeURIComponent(preview.logId)}/restore`,
      operationId: input.operationId, epoch: Number(state.epoch),
      body: {
        operationId: input.operationId, epoch: Number(state.epoch), authzVersion: Number(state.authz_version),
        sourceRevision: input.sourceRevision,
        sourceDigest: preview.sourceDigest, expectedRevision: input.expectedRevision, reason: input.reason,
        ...(input.confirmationId ? { confirmationId: input.confirmationId } : {})
      }
    });
    return { state: 'committed', scope: 'team', operationId: input.operationId };
  }
  return writeCollabLocalTransaction(db, () => {
    if (preview.currentDeleted) {
      if (!input.confirmationId) throw new Error('已删恢复缺少一次性确认');
      const confirmation = db.prepare('SELECT * FROM collab_confirmations WHERE confirmation_id=? AND owner_key=?')
        .get(input.confirmationId, ownerKey) as { operation_id: string; target_json: string; expires_at: string; consumed_at: string | null } | undefined;
      if (!confirmation || confirmation.operation_id !== input.operationId || confirmation.consumed_at || Date.parse(confirmation.expires_at) <= Date.now()) {
        throw new Error('恢复确认无效、已使用或已过期');
      }
      const target = JSON.parse(confirmation.target_json) as { preview: LogRestorePreview; reason: string };
      if (target.preview.previewId !== preview.previewId || target.reason !== input.reason) throw new Error('恢复确认与本次请求不一致');
      db.prepare('UPDATE collab_confirmations SET consumed_at=? WHERE confirmation_id=?').run(new Date().toISOString(), input.confirmationId);
    }
    const version = restoreLocalLogVersionInTx(db, preview.caseId, preview.logId, {
      ownerKey, operationId: input.operationId, sourceRevision: input.sourceRevision,
      expectedRevision: input.expectedRevision, reason: input.reason
    });
    return { state: 'committed' as const, scope: 'private' as const, operationId: input.operationId, revision: version.revision };
  });
}
