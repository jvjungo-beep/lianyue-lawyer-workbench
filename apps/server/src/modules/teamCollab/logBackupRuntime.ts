import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LogBackupJob as PublicLogBackupJob, LogExportPreview } from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getDb } from '../../db.js';
import { runtimeConfig, WORKSPACE_ROOT } from '../../config.js';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { remoteCollabRequest } from './remoteClient.js';
import {
  LogBackupService,
  verifyBackupFile,
  type LogBackupJobRecord,
  type LogBackupLedger,
  type LogBackupSafetyOptions,
  type VerifiedBackup
} from './logBackup.js';
import { snapshotContentDigest, workbenchBackupProvider } from './logBackupProvider.js';
import { portableCase } from './cases.js';

function safety(): LogBackupSafetyOptions {
  return { repositoryRoots: [WORKSPACE_ROOT], caseStorageRoots: [runtimeConfig.caseStorageRoot] };
}

function backupRoot(): string {
  return path.resolve(process.env.TEAM_COLLAB_BACKUP_ROOT || path.join(os.homedir(), '.litigation-harness', 'log-backups'));
}

function approvedBackupDirectory(): string {
  const root = backupRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(root, 0o700);
  return root;
}

const ledger: LogBackupLedger = {
  async getJob(subjectId, operationId) {
    const db = getDb();
    ensureCollabLocalSchema(db);
    const row = db.prepare("SELECT plan_json FROM collab_jobs WHERE operation_id=? AND owner_key=? AND kind='log-backup-core'")
      .get(operationId, subjectId) as { plan_json: string } | undefined;
    return row ? JSON.parse(row.plan_json) as LogBackupJobRecord : null;
  },
  async saveJob(job) {
    const db = getDb();
    writeCollabLocalTransaction(db, () => {
      db.prepare(`INSERT INTO collab_jobs
        (job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,result_json,error,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(job_id) DO UPDATE SET state=excluded.state,plan_json=excluded.plan_json,
          result_json=excluded.result_json,error=excluded.error,updated_at=excluded.updated_at`)
        .run(job.jobId, job.operationId, job.subjectId, 'log-backup-core', JSON.stringify(job), job.fingerprint,
          job.state, job.result ? JSON.stringify(job.result) : null, job.failureReason || null, job.createdAt, job.updatedAt);
    });
  },
  async listJobs() {
    const db = getDb();
    ensureCollabLocalSchema(db);
    const rows = db.prepare("SELECT plan_json FROM collab_jobs WHERE kind='log-backup-core'").all() as Array<{ plan_json: string }>;
    return rows.map(row => JSON.parse(row.plan_json) as LogBackupJobRecord);
  }
};

let service: LogBackupService | undefined;
const verifiedRestoreSources = new Map<string, VerifiedBackup>();

interface BackupSourceMetadata {
  backupId: string;
  filePath: string;
  source: 'private' | 'team';
  subjectId: string;
  caseIds: string[];
  unassignedLogIds: string[];
  verifiedAt: string;
  manifestSha256?: string;
  fileSha256?: string;
  team?: VerifiedBackup['team'];
}

function rememberBackupSource(metadata: BackupSourceMetadata): void {
  const db = getDb();
  writeCollabLocalTransaction(db, () => {
    const jobId = `verified-backup:${metadata.backupId}`;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO collab_jobs
      (job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'verified',?,?)
      ON CONFLICT(job_id) DO UPDATE SET plan_json=excluded.plan_json,updated_at=excluded.updated_at,state='verified'`)
      .run(jobId, `verify-source:${metadata.backupId}`, metadata.subjectId, 'verified-backup-source',
        JSON.stringify(metadata), digestCollabContent(metadata), now, now);
  });
}

export function listVerifiedBackupSources(): Array<BackupSourceMetadata & { requiresReverify: boolean }> {
  const db = getDb();
  ensureCollabLocalSchema(db);
  const rows = db.prepare("SELECT plan_json FROM collab_jobs WHERE kind='verified-backup-source' ORDER BY updated_at DESC").all() as Array<{ plan_json: string }>;
  return rows.map(row => {
    const metadata = JSON.parse(row.plan_json) as BackupSourceMetadata;
    return { ...metadata, requiresReverify: !verifiedRestoreSources.has(metadata.backupId) };
  });
}

export function resetVerifiedRestoreSourcesForTest(): void {
  verifiedRestoreSources.clear();
}

export function verifiedBackupForRestore(backupId: string): VerifiedBackup {
  const verified = verifiedRestoreSources.get(backupId);
  if (verified) return verified;
  const persisted = listVerifiedBackupSources().find(item => item.backupId === backupId);
  if (persisted) throw new Error('该验包记录已持久化；进程重启或换机后必须重新输入独立凭据验包');
  throw new Error('该备份尚未在本会话完成独立验包，请先重新验包');
}

function backupService(): LogBackupService {
  if (!service) {
    const isolationRoot = path.join(os.homedir(), '.litigation-harness', 'backup-verification');
    fs.mkdirSync(isolationRoot, { recursive: true, mode: 0o700 });
    service = new LogBackupService(workbenchBackupProvider, ledger, { ...safety(), isolationRoot });
  }
  return service;
}

function subjectFor(source: 'private' | 'team'): string {
  if (source === 'team') {
    const config = readRemoteCollabConfig();
    if (!config) throw new Error('尚未配置中央协作身份');
    return config.memberUuid;
  }
  return 'local:default';
}

interface StoredPlan {
  planId: string;
  source: 'private' | 'team';
  subjectId: string;
  scope: { caseIds: string[]; unassignedLogIds: string[] };
  centralScope?: { caseIds: string[]; unassignedLogIds: string[] };
  destinationId: string;
  destinationDirectory: string;
  snapshotDigest: string;
  snapshotId?: string;
  snapshotAt?: string;
  watermark?: number;
  expiresAt: string;
}

function normalizeScope(caseIds?: string[], unassignedLogIds?: string[]) {
  const cases = [...new Set(caseIds || [])].sort();
  const unassigned = [...new Set(unassignedLogIds || [])].sort();
  if (!cases.length && !unassigned.length) throw new Error('请明确选择需要备份的案件或未委托日志');
  if (cases.length && unassigned.length) throw new Error('案件与未委托日志必须分包备份');
  if (cases.length > 100 || unassigned.length > 100) throw new Error('单次备份最多明确选择 100 项');
  return { caseIds: cases, unassignedLogIds: unassigned };
}

export async function createLogBackupPlan(input: {
  scope: 'private' | 'team'; caseIds?: string[]; unassignedLogIds?: string[]; destinationId?: string;
}): Promise<LogExportPreview> {
  const db = getDb();
  ensureCollabLocalSchema(db);
  if (collabMode() !== 'remote' && input.scope === 'team') throw new Error('本机模式没有中央团队事实源');
  const scope = normalizeScope(input.caseIds, input.unassignedLogIds);
  const subjectId = subjectFor(input.scope);
  const centralScope = input.scope === 'team'
    ? { caseIds: scope.caseIds.map(caseId => portableCase(caseId)), unassignedLogIds: [...scope.unassignedLogIds] }
    : scope;
  const planId = randomUUID();
  const destinationDirectory = approvedBackupDirectory();
  const destinationId = input.destinationId || 'default-private-backup';
  const pending: StoredPlan = {
    planId, source: input.scope, subjectId, scope, centralScope, destinationId, destinationDirectory,
    snapshotDigest: 'pending', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString()
  };
  writeCollabLocalTransaction(db, () => {
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'queued',?,?)`)
      .run(planId, `plan:${planId}`, subjectId, 'log-backup-plan', JSON.stringify(pending),
        digestCollabContent(pending), new Date().toISOString(), new Date().toISOString());
  });
  const snapshot = await workbenchBackupProvider.acquire({ planId, source: input.scope, subjectId, scope: centralScope });
  const stored: StoredPlan = {
    ...pending,
    snapshotDigest: snapshotContentDigest(snapshot),
    snapshotId: snapshot.snapshotId,
    snapshotAt: snapshot.snapshotAt,
    ...(snapshot.team ? { watermark: snapshot.team.H } : {})
  };
  db.prepare('UPDATE collab_jobs SET plan_json=?,request_fingerprint=?,state=? WHERE job_id=?')
    .run(JSON.stringify(stored), digestCollabContent(stored), 'verified', planId);
  const versionCount = snapshot.logs.reduce((sum, log) => sum + log.versions.length, 0);
  const deletedCount = snapshot.logs.filter(log => log.versions.at(-1)?.deleted).length;
  const exclusions = Object.entries(snapshot.exclusions?.reduce((map, item) => map.set(item.kind, (map.get(item.kind) || 0) + 1), new Map<string, number>()) || [])
    .map(([code, count]) => ({ code, count, message: `${count} 项未纳入：${code}` }));
  const estimatedBytes = snapshot.logs.reduce((sum, log) => sum + log.versions.reduce((inner, version) => inner + Buffer.byteLength(version.content || ''), 0), 0) + 64 * 1024;
  return {
    planId, scope: input.scope, purpose: 'log_backup', caseIds: scope.caseIds,
    ...(scope.unassignedLogIds.length ? { unassignedLogIds: scope.unassignedLogIds } : {}),
    destinationId, destinationLabel: destinationDirectory, snapshotId: snapshot.snapshotId,
    ...(snapshot.team ? { watermark: snapshot.team.H } : {}), capturedAt: snapshot.snapshotAt,
    expiresAt: stored.expiresAt, entryCount: snapshot.logs.length, versionCount, deletedCount,
    estimatedBytes, exclusions, manifestDigest: stored.snapshotDigest
  };
}

function storedPlan(planId: string): StoredPlan {
  const row = getDb().prepare("SELECT plan_json FROM collab_jobs WHERE job_id=? AND kind='log-backup-plan'").get(planId) as
    { plan_json: string } | undefined;
  if (!row) throw new Error('备份计划不存在');
  const plan = JSON.parse(row.plan_json) as StoredPlan;
  if (Date.parse(plan.expiresAt) <= Date.now()) throw new Error('备份计划已过期');
  return plan;
}

export async function startLogBackup(input: {
  operationId: string; planId: string; scope: 'private' | 'team'; caseIds?: string[];
  unassignedLogIds?: string[]; destinationId: string; password: string;
}): Promise<PublicLogBackupJob> {
  const plan = storedPlan(input.planId);
  const scope = normalizeScope(input.caseIds, input.unassignedLogIds);
  if (plan.source !== input.scope || plan.destinationId !== input.destinationId || JSON.stringify(plan.scope) !== JSON.stringify(scope)) {
    throw new Error('备份执行参数与预览不一致');
  }
  const executionScope = plan.centralScope || scope;
  return backupService().start({
    operationId: input.operationId, planId: input.planId, source: plan.source, subjectId: plan.subjectId,
    caseIds: executionScope.caseIds, unassignedLogIds: executionScope.unassignedLogIds,
    destination: { destinationId: plan.destinationId, directory: plan.destinationDirectory, approved: true },
    password: input.password
  }) as Promise<unknown> as Promise<PublicLogBackupJob>;
}

export async function getLogBackupJob(jobId: string): Promise<PublicLogBackupJob | null> {
  const job = await backupService().peekJobById(jobId) as unknown as PublicLogBackupJob & {
    source?: 'private' | 'team'; subjectId?: string;
    scope?: { caseIds?: string[]; unassignedLogIds?: string[] };
    result?: { filePath?: string; manifestSha256?: string; fileSha256?: string; verifiedAt?: string };
    team?: VerifiedBackup['team'];
  } | null;
  if (job?.state === 'verified' && job.backupId && (job.location || job.result?.filePath)) {
    rememberBackupSource({
      backupId: job.backupId,
      filePath: job.location || job.result!.filePath!,
      source: job.source || 'private',
      subjectId: job.subjectId || (job.scope === 'team' ? readRemoteCollabConfig()?.memberUuid : 'local:default') || 'local:default',
      caseIds: job.caseIds || job.scope?.caseIds || [],
      unassignedLogIds: job.unassignedLogIds || job.scope?.unassignedLogIds || [],
      verifiedAt: job.verifiedAt || job.result?.verifiedAt || job.updatedAt,
      ...(job.result?.manifestSha256 ? { manifestSha256: job.result.manifestSha256 } : {}),
      ...(job.result?.fileSha256 ? { fileSha256: job.result.fileSha256 } : {}),
      ...(job.team ? { team: job.team } : {})
    });
  }
  return job;
}

export async function verifySelectedLogBackup(input: { filePath: string; password: string }): Promise<VerifiedBackup> {
  const verified = await verifyBackupFile({
    filePath: input.filePath, password: input.password, approved: true, ...safety(),
    authorizeTeam: async manifest => {
      const config = readRemoteCollabConfig();
      if (!config || !manifest.team || manifest.team.workspaceId !== config.workspaceId) throw new Error('团队备份身份或工作区不匹配');
      await remoteCollabRequest(config, {
        method: 'GET', path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/snapshot/${encodeURIComponent(manifest.snapshotId)}/verify`
      });
    }
  });
  verifiedRestoreSources.set(verified.backupId, verified);
  rememberBackupSource({
    backupId: verified.backupId, filePath: input.filePath, source: verified.source, subjectId: verified.subjectId,
    caseIds: [...verified.caseIds], unassignedLogIds: [...verified.unassignedLogIds], verifiedAt: verified.verifiedAt,
    manifestSha256: verified.manifestSha256, fileSha256: verified.fileSha256,
    ...(verified.team ? { team: verified.team } : {})
  });
  return verified;
}
