import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  CaseLogEntry,
  LogBackupInventory,
  LogBackupInventoryFile,
  LogBackupInventoryGroup,
  LogBackupJob as PublicLogBackupJob,
  LogBackupSelection,
  LogBackupSelectionCandidate,
  LogBackupSelectionResponse,
  LogBackupVerificationParts,
  LogExportPreview
} from '@litigation/shared';
import { digestCollabContent } from '@litigation/shared';
import { getDb, getCaseRow } from '../../db.js';
import { runtimeConfig, WORKSPACE_ROOT } from '../../config.js';
import { collabMode, readRemoteCollabConfig } from './remoteConfig.js';
import { ensureCollabLocalSchema, writeCollabLocalTransaction } from './localStore.js';
import { RemoteCollabError, remoteCollabRequest } from './remoteClient.js';
import {
  LogBackupError,
  LogBackupService,
  validateSelectedFile,
  verifyBackupFile,
  type LogBackupJobRecord,
  type LogBackupLedger,
  type LogBackupSafetyOptions,
  type VerifiedBackup
} from './logBackup.js';
import { snapshotContentDigest, workbenchBackupProvider } from './logBackupProvider.js';
import { portableCase } from './cases.js';
import {
  LogBackupError as LogBackupRuntimeError, assertV2BackupEligible, assertV2BackupManifestClean, v2BackupPackageHeader
} from './logBackup.js';
import { ensureLogLocalSchemaV2, getProfilePublicV2, listProjectionRowsV2 } from './logLocalStoreV2.js';
import { assertWorkLogProfileReadableV2 } from './logSyncV2.js';
import { workLogV2Request } from './logRemoteV2Client.js';
import { assertCaseNotV2LegacyExport, resolveCaseMappingForProfile } from './logQuery.js';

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
  // 已由个人空间同步接管的案件：旧本机/团队备份入口拒绝，避免绕过 V2 策略与对客边界。
  for (const caseId of scope.caseIds) assertCaseNotV2LegacyExport(db, caseId);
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
  let availableBytes: number | null = null;
  try {
    const stat = fs.statfsSync(destinationDirectory);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(free)) availableBytes = free;
  } catch { availableBytes = null; }
  const existingJobs = ledger.listJobs ? await ledger.listJobs() : [];
  const newOldCoexist = existingJobs.some((job) => job.state === 'verified' && job.source === input.scope && job.subjectId === subjectId
    && job.destinationId === destinationId);
  return {
    planId, scope: input.scope, purpose: 'log_backup', caseIds: scope.caseIds,
    ...(scope.unassignedLogIds.length ? { unassignedLogIds: scope.unassignedLogIds } : {}),
    destinationId, destinationLabel: destinationDirectory, snapshotId: snapshot.snapshotId,
    ...(snapshot.team ? { watermark: snapshot.team.H } : {}), capturedAt: snapshot.snapshotAt,
    expiresAt: stored.expiresAt, entryCount: snapshot.logs.length, versionCount, deletedCount,
    estimatedBytes, estimatedPeakBytes: estimatedBytes * 2 + 16 * 1024 * 1024,
    availableBytes, newOldCoexist, exclusions, manifestDigest: stored.snapshotDigest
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
  for (const caseId of plan.scope.caseIds) assertCaseNotV2LegacyExport(getDb(), caseId);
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


interface StoredBackupSelection extends LogBackupSelection {
  filePath: string;
  realPath: string;
  mtimeMs: number;
  used: boolean;
}

interface StoredBackupCandidate {
  filePath: string;
  expiresAt: string;
}

const backupSelections = new Map<string, StoredBackupSelection>();
const backupCandidates = new Map<string, StoredBackupCandidate>();
const SELECTION_TTL_MS = 5 * 60_000;

export function resetBackupSelectionsForTest(): void {
  backupSelections.clear();
  backupCandidates.clear();
}

function currentBackupSubject(): string {
  return readRemoteCollabConfig()?.memberUuid || 'local:default';
}

function currentBackupScope(): 'private' | 'team' {
  return collabMode() === 'remote' ? 'team' : 'private';
}

function pathInsideRoot(realPath: string, realRoot: string): boolean {
  const rel = path.relative(realRoot, realPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function fileSha256Hex(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function approvedDirectoryCandidates(): LogBackupSelectionCandidate[] {
  const root = approvedBackupDirectory();
  const rootReal = fs.realpathSync.native(root);
  const now = Date.now();
  for (const [id, candidate] of Array.from(backupCandidates.entries())) {
    if (Date.parse(candidate.expiresAt) <= now) backupCandidates.delete(id);
  }
  const candidates: LogBackupSelectionCandidate[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.toLowerCase().endsWith('.lhb')) continue;
    const fullPath = path.join(root, entry.name);
    try {
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const validated = validateSelectedFile(fullPath, safety());
      const real = fs.realpathSync.native(validated);
      if (!pathInsideRoot(real, rootReal)) continue;
      const candidateId = `cand_${randomUUID()}`;
      backupCandidates.set(candidateId, { filePath: fullPath, expiresAt: new Date(now + SELECTION_TTL_MS).toISOString() });
      candidates.push({
        candidateId,
        fileName: entry.name,
        sizeBytes: stat.size,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        origin: 'approved_private_directory'
      });
    } catch {
      // 不可验证的候选不进入列表；不读取或上传内容。
    }
  }
  return candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * R10b：由本机服务选择备份包。无系统选择器时列出已批准私有目录候选；绑定主体、真实路径、大小、摘要与短时一次性 selectionId。
 * 只返回元数据，不读取包内正文，不写业务库。
 */
export async function selectLogBackup(input: {
  candidateId?: string;
  sourceBackupId?: string;
  listOnly?: boolean;
} = {}): Promise<LogBackupSelectionResponse> {
  const candidates = approvedDirectoryCandidates();
  if (input.listOnly || (!input.candidateId && !input.sourceBackupId)) {
    return {
      systemPickerAvailable: false,
      message: '当前服务运行环境没有可用系统文件选择器；已列出批准私有备份目录内的候选包，无需手填路径。',
      candidates
    };
  }
  let filePath = '';
  if (input.candidateId) {
    const candidate = backupCandidates.get(input.candidateId.trim());
    if (!candidate) throw new LogBackupError('候选备份包已失效，请重新选择', 'BACKUP_SELECTION_CANDIDATE_EXPIRED', 409);
    if (Date.parse(candidate.expiresAt) <= Date.now()) {
      backupCandidates.delete(input.candidateId);
      throw new LogBackupError('候选备份包已过期，请重新选择', 'BACKUP_SELECTION_CANDIDATE_EXPIRED', 409);
    }
    filePath = candidate.filePath;
  } else {
    const sourceId = input.sourceBackupId!.trim();
    const source = listVerifiedBackupSources().find((item) => item.backupId === sourceId);
    if (!source) throw new LogBackupError('未找到该既有验包记录', 'VERIFIED_SOURCE_NOT_FOUND', 404);
    filePath = source.filePath;
  }
  try {
    const validated = validateSelectedFile(filePath, safety());
    if (!validated.toLowerCase().endsWith('.lhb')) {
      throw new LogBackupError('只能选择本机日志备份 .lhb 包', 'INVALID_BACKUP_FILE', 400);
    }
    const realPath = fs.realpathSync.native(validated);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new LogBackupError('所选对象不是普通备份文件', 'INVALID_BACKUP_FILE', 400);
    const selectionId = `sel_${randomUUID()}`;
    const expiresAt = new Date(Date.now() + SELECTION_TTL_MS).toISOString();
    const sha256 = fileSha256Hex(filePath);
    const subjectId = currentBackupSubject();
    const scope = currentBackupScope();
    const view: LogBackupSelection = {
      selectionId,
      fileName: path.basename(filePath),
      sizeBytes: stat.size,
      sha256,
      expiresAt,
      subjectId,
      source: scope
    };
    backupSelections.set(selectionId, {
      ...view,
      filePath,
      realPath,
      mtimeMs: stat.mtimeMs,
      used: false
    });
    return {
      systemPickerAvailable: false,
      message: '已在本机服务绑定所选备份包（短时一次性）；验证时将再次复核真实路径、大小与摘要。',
      candidates,
      selection: view
    };
  } catch (error) {
    if (error instanceof LogBackupError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new LogBackupError(`无法选择该备份包：${detail}`, 'BACKUP_SELECTION_REJECTED', 400);
  }
}

function verificationParts(verified: VerifiedBackup): LogBackupVerificationParts {
  const logCount = verified.counts?.logCount ?? verified.logs.length;
  const versionCount = verified.counts?.versionCount ?? verified.logs.reduce((sum, log) => sum + log.versions.length, 0);
  const deletedCount = verified.counts?.deletedLogCount ?? verified.logs.filter((log) => log.deleted).length;
  return {
    integrity: {
      ok: true,
      message: `完整性通过：清单 SHA-256 ${verified.manifestSha256.slice(0, 16)}… · 文件 ${verified.fileSize} 字节 · ${verified.entryCount} 个条目`
    },
    source: {
      ok: true,
      message: `来源：${verified.source === 'team' ? '中央团队快照' : '仅本机私有'} · 主体 ${verified.subjectId}`
    },
    versions: {
      ok: true,
      message: `版本：日志 ${logCount} 条 · 历史 ${versionCount} 版 · 删除标记 ${deletedCount} 条`
    },
    recoverability: {
      ok: true,
      requiresOriginalDatabase: true,
      message: '已验包，仍需恢复原库或重新连接团队；不会自动整包入库，也不能据此声称整机可恢复。'
    }
  };
}

export async function verifyLogBackupWithSelection(input: {
  selectionId?: string;
  password?: string;
}): Promise<VerifiedBackup & { verificationParts: LogBackupVerificationParts }> {
  const selectionId = typeof input.selectionId === 'string' ? input.selectionId.trim() : '';
  if (!selectionId) {
    throw new LogBackupError('验证必须使用本机选包产生的一次性 selectionId，不能只传路径和布尔值', 'BACKUP_SELECTION_REQUIRED', 400);
  }
  const stored = backupSelections.get(selectionId);
  if (!stored) throw new LogBackupError('选包选择不存在、已使用或已过期，请重新选择', 'BACKUP_SELECTION_EXPIRED', 409);
  backupSelections.delete(selectionId);
  if (stored.used || Date.parse(stored.expiresAt) <= Date.now()) {
    throw new LogBackupError('选包选择已过期或已使用，请重新选择', 'BACKUP_SELECTION_EXPIRED', 409);
  }
  if (currentBackupSubject() !== stored.subjectId && collabMode() === 'remote') {
    throw new LogBackupError('协作主体或工作区已变化，请重新选包验证', 'BACKUP_SUBJECT_CHANGED', 409);
  }
  let realPath = '';
  try {
    realPath = fs.realpathSync.native(validateSelectedFile(stored.filePath, safety()));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new LogBackupError(`选包后路径校验失败：${detail}`, 'BACKUP_SELECTION_CHANGED', 409);
  }
  const stat = fs.lstatSync(stored.filePath);
  const digest = fileSha256Hex(stored.filePath);
  if (realPath !== stored.realPath || stat.size !== stored.sizeBytes || digest !== stored.sha256 || stat.mtimeMs !== stored.mtimeMs) {
    throw new LogBackupError('选包后文件位置、大小、时间或摘要已变化，请重新选择后再验证', 'BACKUP_SELECTION_CHANGED', 409);
  }
  const verified = await verifySelectedLogBackup({ filePath: stored.filePath, password: String(input.password || '') });
  return { ...verified, verificationParts: verificationParts(verified) };
}

/**
 * R10a：只读容量盘点，解释每个已验证备份包的保护原因与预计可释放空间。
 * 不执行任何删除、不移动文件、不解密未知包；未知空间以 null 表示。
 */
export async function getLogBackupInventory(): Promise<LogBackupInventory> {
  const jobs = ledger.listJobs ? await ledger.listJobs() : [];
  const byBackup = new Map<string, {
    backupId: string;
    filePath: string;
    source: 'private' | 'team';
    subjectId: string;
    destinationId: string;
    destinationDirectory: string;
    createdAt: string;
    lastVerifiedAt: string;
    jobCount: number;
    reuseKey?: string;
    expectedSize?: number;
    counts?: VerifiedBackup['counts'];
    snapshotAt?: string;
  }>();
  for (const job of jobs) {
    if (job.state !== 'verified' || !job.result?.filePath) continue;
    const result = job.result;
    const existing = byBackup.get(result.backupId);
    const destination = (job as LogBackupJobRecord & { destination?: { destinationId?: string; directory?: string } }).destination;
    const destinationId = job.destinationId || destination?.destinationId || 'default-private-backup';
    const destinationDirectory = destination?.directory || '';
    const createdAt = result.originalGeneratedAt || result.verifiedAt || job.createdAt;
    const verifiedAt = result.verifiedAt || job.updatedAt;
    if (!existing) {
      byBackup.set(result.backupId, {
        backupId: result.backupId,
        filePath: result.filePath,
        source: job.source,
        subjectId: job.subjectId,
        destinationId,
        destinationDirectory,
        createdAt,
        lastVerifiedAt: verifiedAt,
        jobCount: 1,
        reuseKey: (job as LogBackupJobRecord).reuseKey,
        expectedSize: result.sizeBytes,
        counts: job.counts,
        snapshotAt: job.snapshotAt
      });
    } else {
      existing.jobCount += 1;
      if (createdAt < existing.createdAt) existing.createdAt = createdAt;
      if (verifiedAt > existing.lastVerifiedAt) existing.lastVerifiedAt = verifiedAt;
      if (!existing.reuseKey) existing.reuseKey = (job as LogBackupJobRecord).reuseKey;
    }
  }
  const db = getDb();
  ensureCollabLocalSchema(db);
  const receiptRows = db.prepare('SELECT receipt_json FROM local_log_receipts WHERE receipt_json IS NOT NULL').all() as Array<{ receipt_json: string }>;
  const restoreRefs = new Map<string, number>();
  for (const row of receiptRows) {
    try {
      const parsed = JSON.parse(row.receipt_json) as { backupId?: unknown };
      if (typeof parsed.backupId === 'string' && parsed.backupId) {
        restoreRefs.set(parsed.backupId, (restoreRefs.get(parsed.backupId) || 0) + 1);
      }
    } catch { /* 旧回执无法解析时不计引用，不推断 */ }
  }

  const files: LogBackupInventoryFile[] = [];
  const warnings: string[] = [];
  for (const item of byBackup.values()) {
    let status: LogBackupInventoryFile['status'] = 'available';
    let sizeBytes = item.expectedSize || 0;
    try {
      const stat = fs.lstatSync(item.filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        status = 'changed';
        warnings.push(`${item.backupId} 的成品路径不是普通文件，已标为需核实。`);
      } else {
        sizeBytes = stat.size;
        if (item.expectedSize && stat.size !== item.expectedSize) {
          status = 'changed';
          warnings.push(`${item.backupId} 的成品大小与台账不一致，已标为需核实。`);
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      status = code === 'ENOENT' ? 'missing' : 'unreadable';
      warnings.push(`${item.backupId} 的成品文件${status === 'missing' ? '缺失' : '不可读取'}，已标为需核实。`);
    }
    const restoreReferences = restoreRefs.get(item.backupId) || 0;
    const reasons: string[] = [];
    if (status !== 'available') reasons.push('成品不可完整读取，需保留原件待核实');
    if (restoreReferences > 0) reasons.push(`已被回退操作引用 ${restoreReferences} 次`);
    files.push({
      backupId: item.backupId,
      filePath: item.filePath,
      fileName: path.basename(item.filePath),
      sizeBytes,
      source: item.source,
      subjectId: item.subjectId,
      destinationId: item.destinationId,
      destinationDirectory: item.destinationDirectory,
      createdAt: item.createdAt,
      lastVerifiedAt: item.lastVerifiedAt,
      reusedCount: Math.max(0, item.jobCount - 1),
      ...(item.reuseKey ? { reuseKey: item.reuseKey } : {}),
      protected: true,
      protectionReasons: reasons,
      restoreReferences,
      status,
      ...(item.counts || item.snapshotAt ? {
        contentRange: {
          ...(item.counts?.logCount !== undefined ? { logCount: item.counts.logCount } : {}),
          ...(item.counts?.versionCount !== undefined ? { versionCount: item.counts.versionCount } : {}),
          ...(item.counts?.deletedLogCount !== undefined ? { deletedCount: item.counts.deletedLogCount } : {}),
          ...(item.snapshotAt ? { snapshotAt: item.snapshotAt } : {})
        }
      } : {}),
      contentRangeKnown: Boolean(item.counts || item.snapshotAt)
    });
  }

  const groupMap = new Map<string, LogBackupInventoryFile[]>();
  for (const file of files) {
    const key = `${file.source}:${file.subjectId}:${file.destinationId}:${file.destinationDirectory}`;
    const list = groupMap.get(key) || [];
    list.push(file);
    groupMap.set(key, list);
  }
  const groups: LogBackupInventoryGroup[] = [];
  for (const [key, groupFiles] of groupMap.entries()) {
    const sorted = groupFiles.slice().sort((a, b) => b.lastVerifiedAt.localeCompare(a.lastVerifiedAt) || b.createdAt.localeCompare(a.createdAt));
    const latestTwoKeys = new Set<string>();
    for (const file of sorted) {
      if (latestTwoKeys.size >= 2) break;
      latestTwoKeys.add(file.reuseKey || file.backupId);
    }
    for (const file of sorted) {
      const keyForState = file.reuseKey || file.backupId;
      if (latestTwoKeys.has(keyForState)) {
        file.protectionReasons.push('最近两个不同且验证通过的状态之一');
      } else {
        file.protectionReasons.push('旧状态仍含独有历史版本或尚未证明有已验替代，继续保留');
      }
      file.protected = true;
    }
    if (!sorted.some((file) => file.protected)) {
      for (const file of sorted) file.protected = true;
    }
    const unknownGroup = sorted.some((file) => file.status === 'unreadable' || file.status === 'changed');
    groups.push({
      key,
      source: sorted[0].source,
      subjectId: sorted[0].subjectId,
      destinationId: sorted[0].destinationId,
      destinationDirectory: sorted[0].destinationDirectory,
      files: sorted,
      protectedCount: sorted.filter((file) => file.protected).length,
      estimatedReleasableBytes: unknownGroup ? null : 0,
      reclaimNote: '当前全部已验证状态均受保护（最近两个不同状态、独有历史版本、回退引用或待核实成品）；不提供后台删除，清理入口未启用。'
    });
  }
  const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const unknownBytes = files.some((file) => file.status === 'unreadable' || file.status === 'changed') ? null : 0;
  return {
    generatedAt: new Date().toISOString(),
    backupRoot: approvedBackupDirectory(),
    totalFiles: files.length,
    totalBytes,
    estimatedReleasableBytes: unknownBytes === null ? null : 0,
    unknownBytes,
    files,
    groups,
    protections: [
      '最近两个不同且验证通过的状态受保护',
      '仍含独有历史版本的旧状态受保护',
      '已被回退操作引用、缺失、损坏或无法验证的成品受保护并标为待核实',
      '正式日志版本不跟随备份包清理；不执行后台删除或自动清理'
    ],
    warnings,
    cleanupExecution: 'disabled'
  };
}


// ─── M2.4 个人空间 V2 备份清单预览（策略校验 + 固定快照 + 洁净清单） ──────────
export async function createV2LogBackupPlan(input: {
  profileId: string; caseId?: string; localCaseId?: string; portableCaseId?: string; destinationId?: string;
}): Promise<LogExportPreview> {
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const profile = getProfilePublicV2(db, input.profileId);
  if (!profile) throw new RemoteCollabError('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  if (profile.spaceKind !== 'personal' || !profile.featureFlags.personalSync) {
    throw new RemoteCollabError('该工作区个人日志同步开关未开启', 403, 'FEATURE_DISABLED');
  }
  assertWorkLogProfileReadableV2(db, input.profileId);
  const mapping = resolveCaseMappingForProfile(db, input.profileId, {
    ...(input.caseId || input.localCaseId ? { localCaseId: input.caseId || input.localCaseId } : {}),
    ...(input.portableCaseId ? { portableCaseId: input.portableCaseId } : {})
  });
  if (mapping.ambiguous) throw new RemoteCollabError('案件映射待匹配，不能备份', 409, 'CASE_MAPPING_PENDING');
  if (!mapping.portableCaseId || !mapping.localCaseId) {
    throw new RemoteCollabError('备份必须明确已核验并关联本机卷宗的案件', 409, 'CASE_MAPPING_REQUIRED');
  }
  const local = getCaseRow(mapping.localCaseId);
  if (!local) throw new RemoteCollabError('案件不存在', 404, 'CASE_NOT_FOUND');

  const pages: Array<{
    snapshotId: string; purpose: string; watermark: number; manifestDigest: string;
    totalCount: number; nextPageToken?: string | null;
    items: Array<{ objectType: string; objectId: string; revision: number; deleted: boolean; payload: Record<string, unknown>; versions?: Array<Record<string, unknown>> }>;
  }> = [];
  let snapshotId = '';
  let pageToken = '';
  for (let index = 0; index < 1000; index += 1) {
    const query = pageToken
      ? `purpose=log_backup&snapshotId=${encodeURIComponent(snapshotId)}&pageToken=${encodeURIComponent(pageToken)}&pageSize=100`
      : `purpose=log_backup&portableCaseId=${encodeURIComponent(mapping.portableCaseId)}&pageSize=100`;
    const raw = await workLogV2Request<typeof pages[number]>(input.profileId, {
      method: 'GET', path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot?${query}`
    });
    if (!snapshotId) snapshotId = raw.snapshotId;
    pages.push(raw);
    pageToken = raw.nextPageToken || '';
    if (!pageToken) break;
  }
  const first = pages[0];
  if (!first) throw new RemoteCollabError('备份快照为空', 409, 'EXPORT_SNAPSHOT_CHANGED');
  if (pages.some((page) => page.snapshotId !== first.snapshotId || page.watermark !== first.watermark
    || page.manifestDigest !== first.manifestDigest || page.totalCount !== first.totalCount)) {
    throw new RemoteCollabError('备份快照分页不属于同一授权水位', 409, 'EXPORT_SNAPSHOT_CHANGED');
  }
  const verified = await workLogV2Request<{
    valid?: boolean; snapshotId?: string; watermark?: number; manifestDigest?: string; totalCount?: number;
  }>(input.profileId, {
    method: 'GET',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/snapshot/${encodeURIComponent(first.snapshotId)}/verify`
  });
  if (verified.valid !== true || verified.snapshotId !== first.snapshotId
    || Number(verified.watermark) !== first.watermark || verified.manifestDigest !== first.manifestDigest
    || Number(verified.totalCount) !== first.totalCount) {
    throw new RemoteCollabError('中央备份快照校验未通过', 409, 'EXPORT_SNAPSHOT_CHANGED');
  }
  const items = pages.flatMap((page) => page.items);
  if (items.length !== first.totalCount) throw new RemoteCollabError('备份快照分页不完整', 409, 'EXPORT_SNAPSHOT_CHANGED');
  const logs: CaseLogEntry[] = [];
  const manifestLogs: Array<Record<string, unknown>> = [];
  let versionCount = 0;
  let deletedCount = 0;
  let estimatedBytes = 0;
  for (const item of items) {
    if (item.objectType !== 'work_log' || item.objectId !== item.payload?.logId) {
      throw new RemoteCollabError('备份清单包含无效对象', 409, 'BACKUP_MANIFEST_UNSAFE');
    }
    const versions = Array.isArray(item.versions) ? item.versions : [];
    if (versions.length !== Number(item.revision)
      || versions.some((version, index) => Number(version.revision) !== index + 1)) {
      throw new RemoteCollabError(`日志 ${item.objectId} 的版本链不完整，拒绝生成备份清单`, 409, 'BACKUP_VERSION_CHAIN_INCOMPLETE');
    }
    versionCount += versions.length;
    if (item.deleted) deletedCount += 1;
    for (const version of versions) {
      if (version.deleted !== true && typeof version.content !== 'string') {
        throw new RemoteCollabError('备份版本缺少正文或删除标记', 409, 'BACKUP_MANIFEST_UNSAFE');
      }
      estimatedBytes += Buffer.byteLength(typeof version.content === 'string' ? version.content : '');
    }
    manifestLogs.push({ logId: item.objectId, revision: item.revision, deleted: item.deleted, versions: versions.length });
    logs.push({
      id: item.objectId, caseId: mapping.localCaseId, caseName: local.profile.caseName,
      date: String(item.payload.logDate ?? ''), content: '', source: 'manual',
      authorId: null, authorName: null, createdAt: '', teamReadOnly: true,
      clientVisible: item.payload.clientVisible === true,
      revision: Number(item.revision)
    });
  }
  // 洁净清单校验：不得含草稿、未决、凭据或原始整批。
  assertV2BackupManifestClean({ logs: manifestLogs });
  const manifestDigest = digestCollabContent(manifestLogs);
  const packageHeader = v2BackupPackageHeader({
    workspaceId: profile.workspaceId, serverInstanceId: profile.serverInstanceId,
    profileId: input.profileId, spaceKind: profile.spaceKind,
    audience: 'personal', policyDigest: digestCollabContent({ flags: profile.featureFlags }),
    manifestDigest
  });
  const destinationDirectory = approvedBackupDirectory();
  const destinationId = input.destinationId || 'default-private-backup';
  const planId = randomUUID();
  const capturedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  const pending = {
    planId, profileId: input.profileId, portableCaseId: mapping.portableCaseId,
    localCaseId: mapping.localCaseId, destinationId, destinationDirectory,
    snapshotId: first.snapshotId, watermark: first.watermark, manifestDigest,
    packageHeader, entryCount: logs.length, versionCount, deletedCount, capturedAt, expiresAt,
    privileges: ['read', 'history', 'view_deleted', 'log_backup']
  };
  writeCollabLocalTransaction(db, () => {
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'verified',?,?)`)
      .run(planId, `plan-backup-v2:${planId}`, `v2:${input.profileId}`, 'log-backup-plan-v2',
        JSON.stringify(pending), manifestDigest, capturedAt, capturedAt);
  });
  let availableBytes: number | null = null;
  try {
    const stat = fs.statfsSync(destinationDirectory);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(free)) availableBytes = free;
  } catch { availableBytes = null; }
  return {
    planId, scope: 'private', purpose: 'log_backup', caseIds: [mapping.localCaseId],
    destinationId, destinationLabel: destinationDirectory,
    snapshotId: first.snapshotId, watermark: first.watermark, capturedAt, expiresAt,
    entryCount: logs.length, versionCount, deletedCount,
    estimatedBytes: estimatedBytes + 64 * 1024,
    estimatedPeakBytes: (estimatedBytes + 64 * 1024) * 2 + 16 * 1024 * 1024,
    availableBytes, newOldCoexist: false, exclusions: [], manifestDigest,
    caseName: local.profile.caseName, caseNumber: local.profile.caseNumber || '',
    source: 'local', dateRange: null, formats: ['lhb'],
    shareScopeLabel: '个人空间 V2 备份清单（不含凭据、草稿、未决与原始整批）',
    entries: []
  };
}
