import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CollabConfirmation } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { memberLogConfirmationBody } from './memberConfirmation.js';
import { submitRemoteOperation } from './remoteClient.js';
import { getCaseLog } from '../../caseLogService.js';
import { currentLocalLogRevision, ensureLocalLogBaselineInTx, LocalLogVersionError } from './localLogVersions.js';
import { writeCollabLocalTransaction } from './localStore.js';
import { assertLogNotTakenOverByV2 } from './logAuthorityV2.js';

export async function confirmLogDeletion(
  db: DatabaseSync,
  input: {
    caseId: string; logId: string; expectedRevision: number; operationId: string;
    reason: string; userConfirmed: boolean;
  }
): Promise<CollabConfirmation> {
  if (!input.userConfirmed) throw new Error('必须完成实际二次确认');
  if (!input.reason.trim()) throw new Error('删除原因不能为空');
  if (collabMode() !== 'remote') assertLogNotTakenOverByV2(db, input.logId, input.caseId);
  if (collabMode() === 'remote') {
    const config = readRemoteCollabConfig();
    if (!config) throw new Error('尚未配置中央协作身份');
    const state = db.prepare('SELECT epoch,authz_version FROM remote_sync_state WHERE instance_key=?')
      .get(`${config.workspaceId}:${config.memberUuid}`) as { epoch: number; authz_version: number } | undefined;
    if (!state) throw new Error('本机缺少中央代次或授权版本，请先同步');
    const requestOperationId = `${input.operationId}:confirmation`;
    const body = memberLogConfirmationBody(config, {
      requestOperationId, targetOperationId: input.operationId, action: 'delete_log', logId: input.logId,
      expectedRevision: input.expectedRevision, epoch: Number(state.epoch),
      authzVersion: Number(state.authz_version), reason: input.reason
    });
    const receipt = await submitRemoteOperation(db, {
      action: 'delete', targetId: input.logId, method: 'POST',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/confirmations`,
      operationId: requestOperationId, epoch: Number(state.epoch), body
    });
    return {
      confirmationId: receipt.objectId, workspaceId: config.workspaceId, operationId: input.operationId,
      action: 'delete', targetIds: [input.logId], expectedRevisions: [input.expectedRevision],
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString()
    };
  }
  const log = getCaseLog(input.logId);
  if (!log || log.caseId !== input.caseId) throw new Error('日志不存在或不属于当前案件');
  return writeCollabLocalTransaction(db, () => {
    const ownerKey = log.authorId || log.authorName || 'local:default';
    ensureLocalLogBaselineInTx(db, input.logId, ownerKey);
    const current = currentLocalLogRevision(db, input.logId);
    if (current !== input.expectedRevision) throw new LocalLogVersionError('删除前日志版本已变化，请重新确认', 409, 'REVISION_CONFLICT');
    const confirmationId = randomUUID();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    db.prepare(`INSERT INTO collab_confirmations
      (confirmation_id,owner_key,operation_id,action,target_json,expires_at,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(confirmationId, ownerKey, input.operationId, 'delete', JSON.stringify({
        caseId: input.caseId, logId: input.logId, expectedRevision: input.expectedRevision,
        reason: input.reason, digest: digestCollabContent(log)
      }), expiresAt, new Date().toISOString());
    return {
      confirmationId, workspaceId: 'local', operationId: input.operationId, action: 'delete',
      targetIds: [input.logId], expectedRevisions: [input.expectedRevision], expiresAt
    };
  });
}
