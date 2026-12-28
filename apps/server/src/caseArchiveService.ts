import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseArchiveChecklist,
  CaseArchiveConfirmResult,
  CaseArchivePreview,
  CaseArchiveRecord,
  CaseProfile
} from '@litigation/shared';
import { getCaseRow, getDb } from './db.js';
import { updateCaseProfile, updateCaseProfileGuarded } from './caseManager.js';

export class CaseArchiveError extends Error {
  constructor(message: string, public readonly statusCode = 400, public readonly code = 'CASE_ARCHIVE_ERROR') {
    super(message);
    this.name = 'CaseArchiveError';
  }
}

function ensureArchiveTables(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS case_archives (
      archive_no TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      checklist_digest TEXT NOT NULL,
      location TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL,
      reopened_at TEXT,
      reopen_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_case_archives_case ON case_archives(case_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS case_archive_previews (
      preview_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      checklist_digest TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_archive_operations (
      operation_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      action TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      receipt_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Text(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function hasPendingDraft(caseId: string): number {
  try {
    const row = getDb().prepare('SELECT COUNT(*) AS n FROM local_log_drafts WHERE case_id=?').get(caseId) as { n: number } | undefined;
    return Number(row?.n || 0);
  } catch {
    return 0;
  }
}

function updateArchiveProfileGuarded(
  caseId: string, patch: Partial<CaseProfile>, expectedSnapshot?: Partial<CaseProfile>
): CaseProfile {
  try {
    const updated = updateCaseProfileGuarded(caseId, patch, expectedSnapshot);
    if (!updated) throw new CaseArchiveError('案件不存在', 404, 'CASE_NOT_FOUND');
    return updated;
  } catch (error) {
    if (error instanceof CaseArchiveError) throw error;
    const statusCode = (error as { statusCode?: number }).statusCode || 409;
    const code = (error as { code?: string }).code || 'CASE_DIRECTORY_CONFLICT';
    throw new CaseArchiveError(error instanceof Error ? error.message : String(error), statusCode, code);
  }
}

export function getCaseArchiveChecklist(caseId: string): CaseArchiveChecklist {
  ensureArchiveTables();
  const row = getCaseRow(caseId);
  if (!row) throw new CaseArchiveError('案件不存在', 404, 'CASE_NOT_FOUND');
  const profile = row.profile;
  const blockers: CaseArchiveChecklist['blockers'] = [];
  const warnings: CaseArchiveChecklist['warnings'] = [];
  if (profile.workStatus !== 'pending_archive' && profile.workStatus !== 'archived') {
    blockers.push({ code: 'not_pending_archive', message: '当前案件不是「结案待归档」，请先完成结案处理；归档不会自动补日期或办结任务。' });
  }
  const deadlines = getDb().prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN event_date != '' THEN 1 ELSE 0 END) AS dated
    FROM deadlines WHERE case_id=? AND status='pending'`).get(caseId) as { n: number; dated?: number } | undefined;
  const openDeadlines = Number(deadlines?.n || 0);
  if (openDeadlines > 0) {
    blockers.push({ code: 'open_items', message: `尚有 ${openDeadlines} 项未结待办/节点；正式归档不会代办结，请先处理或明确保留。` });
  }
  const docs = getDb().prepare(`SELECT id, file_name, rel_path, sha256, size_bytes, needs_review
    FROM documents WHERE case_id=? ORDER BY rel_path, file_name`).all(caseId) as Array<{
      id: string; file_name: string; rel_path: string; sha256: string; size_bytes: number; needs_review: number | null;
    }>;
  const rootAbs = path.resolve(row.rootPath);
  const rootAvailable = (() => {
    try {
      if (!fs.existsSync(rootAbs) || !fs.statSync(rootAbs).isDirectory() || fs.lstatSync(rootAbs).isSymbolicLink()) return false;
      fs.accessSync(rootAbs, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch { return false; }
  })();
  if (!rootAvailable) blockers.push({ code: 'location_unavailable', message: '案件目录不存在、不可访问或不可写，禁止完成归档。' });
  const files = docs.map((doc) => {
    const rel = String(doc.rel_path || '').replace(/\\/g, '/');
    const abs = path.resolve(rootAbs, ...rel.split('/').filter(Boolean));
    const relCheck = path.relative(rootAbs, abs);
    const inside = relCheck === '' || (!relCheck.startsWith('..') && !path.isAbsolute(relCheck));
    let exists = false;
    let digestMatches = false;
    if (inside && rel && fs.existsSync(abs)) {
      try {
        const stat = fs.lstatSync(abs);
        exists = stat.isFile() && !stat.isSymbolicLink();
        if (exists) digestMatches = sha256File(abs) === String(doc.sha256 || '');
      } catch { exists = false; digestMatches = false; }
    }
    return { documentId: doc.id, relPath: rel, sha256: String(doc.sha256 || ''), sizeBytes: Number(doc.size_bytes || 0), exists, digestMatches };
  });
  const missingFiles = files.filter((file) => !file.exists || !file.digestMatches);
  if (missingFiles.length) {
    blockers.push({ code: 'files_changed_or_missing', message: `有 ${missingFiles.length} 份材料缺失或摘要变化，请重新核对清单，禁止按旧清单归档。` });
  }
  const reviewDocs = docs.filter((doc) => Number(doc.needs_review) === 1 || String(doc.rel_path || '').replace(/\\/g, '/').startsWith('06_'));
  if (reviewDocs.length) {
    blockers.push({ code: 'pending_intake', message: `有 ${reviewDocs.length} 份待确认收件箱/待复核材料尚未处理完毕。` });
  }
  const draftCount = hasPendingDraft(caseId);
  if (draftCount > 0) blockers.push({ code: 'pending_log_drafts', message: `存在 ${draftCount} 份未提交日志草稿；请先核对或提交，归档不清理草稿。` });
  if (!profile.attorney?.trim()) warnings.push({ code: 'responsible_missing', message: '责任人/承办人未填写，归档记录中将如实留空。' });
  if (!profile.closedDate) warnings.push({ code: 'closed_date_missing', message: '结案日期未填写；归档不会推算或补写日期。' });
  const snapshot = { rootPath: rootAbs, profileUpdatedAt: profile.updatedAt, files };
  const deliverables = docs.map((doc) => ({
    documentId: doc.id,
    fileName: doc.file_name,
    relPath: String(doc.rel_path || '').replace(/\\/g, '/'),
    sha256: String(doc.sha256 || ''),
    sizeBytes: Number(doc.size_bytes || 0)
  }));
  const digestMaterial = {
    caseId,
    caseName: profile.caseName,
    caseNumber: profile.caseNumber,
    workStatus: profile.workStatus || 'active',
    closedDate: profile.closedDate || '',
    attorney: profile.attorney || '',
    location: rootAbs,
    profileUpdatedAt: profile.updatedAt,
    blockers,
    files,
    deliverables
  };
  return {
    caseId,
    caseName: profile.caseName,
    caseNumber: profile.caseNumber,
    workStatus: profile.workStatus || 'active',
    ...(profile.closedDate ? { closedDate: profile.closedDate } : {}),
    ...(profile.attorney ? { responsibleAttorney: profile.attorney } : {}),
    archiveLocation: rootAbs,
    generatedAt: new Date().toISOString(),
    checklistDigest: sha256Text(stableJson(digestMaterial)),
    ready: blockers.length === 0,
    blockers,
    warnings,
    deliverables,
    snapshot
  };
}

function refreshSnapshotDigest(checklist: CaseArchiveChecklist): { ok: boolean; message?: string } {
  for (const file of checklist.snapshot.files) {
    const abs = path.resolve(checklist.snapshot.rootPath, ...file.relPath.split('/'));
    try {
      if (!fs.existsSync(abs) || !fs.lstatSync(abs).isFile() || fs.lstatSync(abs).isSymbolicLink()) {
        return { ok: false, message: `文件缺失或类型变化：${file.relPath}` };
      }
      if (sha256File(abs) !== file.sha256) return { ok: false, message: `文件摘要已变化：${file.relPath}` };
    } catch {
      return { ok: false, message: `文件无法读取：${file.relPath}` };
    }
  }
  return { ok: true };
}

export function previewCaseArchive(caseId: string, input: { checklistDigest?: string }): CaseArchivePreview {
  ensureArchiveTables();
  const checklist = getCaseArchiveChecklist(caseId);
  if (input.checklistDigest && input.checklistDigest !== checklist.checklistDigest) {
    // 调用方所见清单已变化，直接让其重新读取，不生成旧清单预览。
    throw new CaseArchiveError('归档清单内容已变化，请重新读取清单后核对。', 409, 'ARCHIVE_CHECKLIST_STALE');
  }
  if (!checklist.ready) {
    throw new CaseArchiveError(`归档清单尚有阻断项：${checklist.blockers.map((item) => item.message).join('；')}`, 409, 'ARCHIVE_BLOCKED');
  }
  const previewId = `preview_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  const now = new Date().toISOString();
  getDb().prepare(`INSERT INTO case_archive_previews(preview_id,case_id,checklist_digest,snapshot_json,expires_at,created_at)
    VALUES (?,?,?,?,?,?)`).run(previewId, caseId, checklist.checklistDigest, JSON.stringify(checklist), expiresAt, now);
  return { previewId, caseId, checklistDigest: checklist.checklistDigest, expiresAt, checklist };
}

export function confirmCaseArchive(caseId: string, input: {
  previewId?: string;
  operationId?: string;
  checklistDigest?: string;
  confirmed?: boolean;
}): CaseArchiveConfirmResult {
  ensureArchiveTables();
  if (input.confirmed !== true) throw new CaseArchiveError('正式归档必须由律师二次确认', 400, 'ARCHIVE_CONFIRM_REQUIRED');
  const previewId = typeof input.previewId === 'string' ? input.previewId.trim() : '';
  const operationId = typeof input.operationId === 'string' ? input.operationId.trim() : '';
  const checklistDigest = typeof input.checklistDigest === 'string' ? input.checklistDigest.trim() : '';
  if (!previewId || !operationId || !checklistDigest) {
    throw new CaseArchiveError('归档确认必须携带 previewId、操作号和清单摘要', 400, 'ARCHIVE_FIELDS_REQUIRED');
  }
  const db = getDb();
  const requestHash = sha256Text(stableJson({ caseId, previewId, checklistDigest }));
  const existing = db.prepare('SELECT case_id,action,request_hash,receipt_json FROM case_archive_operations WHERE operation_id=?')
    .get(operationId) as { case_id: string; action: string; request_hash: string; receipt_json: string } | undefined;
  if (existing) {
    if (existing.case_id !== caseId || existing.action !== 'archive' || existing.request_hash !== requestHash) {
      throw new CaseArchiveError('该归档操作号已用于不同请求，请先核对原回执。', 409, 'ARCHIVE_OPERATION_CONFLICT');
    }
    const receipt = JSON.parse(existing.receipt_json) as CaseArchiveConfirmResult;
    const current = getCaseRow(caseId);
    return { ...receipt, profile: current?.profile || receipt.profile, replayed: true };
  }
  const preview = db.prepare('SELECT * FROM case_archive_previews WHERE preview_id=?').get(previewId) as {
    preview_id: string; case_id: string; checklist_digest: string; snapshot_json: string;
    expires_at: string; consumed_at: string | null; created_at: string;
  } | undefined;
  if (!preview || preview.case_id !== caseId) throw new CaseArchiveError('归档预览不存在或不属于当前案件', 404, 'ARCHIVE_PREVIEW_NOT_FOUND');
  if (preview.consumed_at) throw new CaseArchiveError('归档预览已使用，请重新核对清单', 409, 'ARCHIVE_PREVIEW_USED');
  if (Date.parse(preview.expires_at) <= Date.now()) throw new CaseArchiveError('归档预览已过期，请重新核对清单', 409, 'ARCHIVE_PREVIEW_EXPIRED');
  if (preview.checklist_digest !== checklistDigest) throw new CaseArchiveError('归档预览与清单摘要不一致', 409, 'ARCHIVE_CHECKLIST_STALE');
  const frozen = JSON.parse(preview.snapshot_json) as CaseArchiveChecklist;
  const live = getCaseArchiveChecklist(caseId);
  if (!live.ready) throw new CaseArchiveError(`归档前复核发现阻断项：${live.blockers.map((item) => item.message).join('；')}`, 409, 'ARCHIVE_BLOCKED');
  if (live.checklistDigest !== checklistDigest) {
    throw new CaseArchiveError('归档前复核发现目标、授权、清单或文件摘要已变化，请重新预览确认。', 409, 'ARCHIVE_CHECKLIST_STALE');
  }
  const fileCheck = refreshSnapshotDigest(live);
  if (!fileCheck.ok) throw new CaseArchiveError(`归档前文件复核失败：${fileCheck.message}`, 409, 'ARCHIVE_FILE_CHANGED');
  const profile = getCaseRow(caseId)?.profile;
  if (!profile) throw new CaseArchiveError('案件不存在', 404, 'CASE_NOT_FOUND');
  if (profile.workStatus !== 'pending_archive') {
    throw new CaseArchiveError('案件状态已变化，必须仍为「结案待归档」才能正式归档。', 409, 'ARCHIVE_STATE_CHANGED');
  }
  const archivedAt = new Date().toISOString();
  const year = archivedAt.slice(0, 4);
  const countRow = db.prepare("SELECT COUNT(*) AS n FROM case_archives WHERE archive_no LIKE ?").get(`ARC-${year}-%`) as { n: number };
  const archiveNo = `ARC-${year}-${String(Number(countRow.n || 0) + 1).padStart(4, '0')}`;
  const location = live.archiveLocation;
  const snapshot = live.snapshot;
  let updated: CaseProfile | null = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    const consumed = db.prepare('UPDATE case_archive_previews SET consumed_at=? WHERE preview_id=? AND consumed_at IS NULL').run(archivedAt, previewId);
    if (Number(consumed.changes) !== 1) throw new CaseArchiveError('归档预览已被其他操作使用，请重新核对。', 409, 'ARCHIVE_PREVIEW_USED');
    updated = updateArchiveProfileGuarded(caseId, {
      workStatus: 'archived',
      workStatusManuallySet: true,
      archiveNo,
      archivedAt
    }, profile);
    db.prepare(`INSERT INTO case_archives(archive_no,case_id,checklist_digest,location,snapshot_json,created_at,status)
      VALUES (?,?,?,?,?,?, 'archived')`).run(archiveNo, caseId, checklistDigest, location, JSON.stringify(snapshot), archivedAt);
    const result: CaseArchiveConfirmResult = {
      caseId,
      archiveNo,
      archivedAt,
      checklistDigest,
      record: { archiveNo, caseId, checklistDigest, location, snapshot, createdAt: archivedAt, status: 'archived' },
      profile: updated
    };
    db.prepare('INSERT INTO case_archive_operations(operation_id,case_id,action,request_hash,receipt_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(operationId, caseId, 'archive', requestHash, JSON.stringify(result), archivedAt);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (updated) {
      try { updateCaseProfile(caseId, { workStatus: 'pending_archive', workStatusManuallySet: true, archiveNo: undefined, archivedAt: undefined }); } catch { /* keep original error */ }
    }
    throw error;
  }
}

export function reopenCaseArchive(caseId: string, input: {
  operationId?: string;
  archiveNo?: string;
  reason?: string;
  confirmed?: boolean;
}): CaseArchiveConfirmResult {
  ensureArchiveTables();
  if (input.confirmed !== true) throw new CaseArchiveError('重开案件必须二次确认', 400, 'REOPEN_CONFIRM_REQUIRED');
  const operationId = typeof input.operationId === 'string' ? input.operationId.trim() : '';
  const archiveNo = typeof input.archiveNo === 'string' ? input.archiveNo.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!operationId || !archiveNo || !reason) throw new CaseArchiveError('重开必须携带操作号、归档编号和理由', 400, 'REOPEN_FIELDS_REQUIRED');
  const db = getDb();
  const requestHash = sha256Text(stableJson({ caseId, archiveNo, reason }));
  const existing = db.prepare('SELECT case_id,action,request_hash,receipt_json FROM case_archive_operations WHERE operation_id=?')
    .get(operationId) as { case_id: string; action: string; request_hash: string; receipt_json: string } | undefined;
  if (existing) {
    if (existing.case_id !== caseId || existing.action !== 'reopen' || existing.request_hash !== requestHash) {
      throw new CaseArchiveError('该重开操作号已用于不同请求，请先核实原回执。', 409, 'ARCHIVE_OPERATION_CONFLICT');
    }
    const receipt = JSON.parse(existing.receipt_json) as CaseArchiveConfirmResult;
    const current = getCaseRow(caseId);
    return { ...receipt, profile: current?.profile || receipt.profile, replayed: true };
  }
  const record = db.prepare('SELECT * FROM case_archives WHERE case_id=? AND archive_no=?').get(caseId, archiveNo) as {
    archive_no: string; case_id: string; checklist_digest: string; location: string;
    snapshot_json: string; created_at: string; status: string; reopened_at: string | null; reopen_reason: string | null;
  } | undefined;
  if (!record) throw new CaseArchiveError('归档记录不存在或编号不匹配', 404, 'ARCHIVE_RECORD_NOT_FOUND');
  if (record.status !== 'archived') throw new CaseArchiveError('该归档记录已重开，旧快照保持只读。', 409, 'ARCHIVE_ALREADY_REOPENED');
  const row = getCaseRow(caseId);
  if (!row) throw new CaseArchiveError('案件不存在', 404, 'CASE_NOT_FOUND');
  if (row.profile.workStatus !== 'archived' || row.profile.archiveNo !== archiveNo) {
    throw new CaseArchiveError('当前案件状态或归档编号与重开请求不一致，请重新核对。', 409, 'ARCHIVE_STATE_CHANGED');
  }
  const now = new Date().toISOString();
  let updated: CaseProfile | null = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare("UPDATE case_archives SET status='reopened', reopened_at=?, reopen_reason=? WHERE archive_no=? AND status='archived'")
      .run(now, reason, archiveNo);
    if (Number(changed.changes) !== 1) throw new CaseArchiveError('归档记录状态已变化，拒绝重复重开。', 409, 'ARCHIVE_STATE_CHANGED');
    updated = updateArchiveProfileGuarded(caseId, {
      workStatus: 'active',
      workStatusManuallySet: true,
      archiveNo: undefined,
      archivedAt: undefined
    }, row.profile);
    const snapshot = JSON.parse(record.snapshot_json) as CaseArchiveChecklist['snapshot'];
    const result: CaseArchiveConfirmResult = {
      caseId,
      archiveNo,
      archivedAt: record.created_at,
      checklistDigest: record.checklist_digest,
      record: {
        archiveNo, caseId, checklistDigest: record.checklist_digest, location: record.location, snapshot,
        createdAt: record.created_at, status: 'reopened', reopenedAt: now, reopenReason: reason
      },
      profile: updated
    };
    db.prepare('INSERT INTO case_archive_operations(operation_id,case_id,action,request_hash,receipt_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(operationId, caseId, 'reopen', requestHash, JSON.stringify(result), now);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (updated) {
      try { updateCaseProfile(caseId, { workStatus: 'archived', workStatusManuallySet: true, archiveNo, archivedAt: record.created_at }); } catch { /* keep original error */ }
    }
    throw error;
  }
}

export function getLatestCaseArchive(caseId: string): CaseArchiveRecord | null {
  ensureArchiveTables();
  const row = getDb().prepare('SELECT * FROM case_archives WHERE case_id=? ORDER BY created_at DESC, archive_no DESC LIMIT 1')
    .get(caseId) as {
      archive_no: string; case_id: string; checklist_digest: string; location: string; snapshot_json: string;
      created_at: string; status: string; reopened_at: string | null; reopen_reason: string | null;
    } | undefined;
  if (!row) return null;
  return {
    archiveNo: row.archive_no,
    caseId: row.case_id,
    checklistDigest: row.checklist_digest,
    location: row.location,
    snapshot: JSON.parse(row.snapshot_json) as CaseArchiveChecklist['snapshot'],
    createdAt: row.created_at,
    status: row.status === 'reopened' ? 'reopened' : 'archived',
    ...(row.reopened_at ? { reopenedAt: row.reopened_at } : {}),
    ...(row.reopen_reason ? { reopenReason: row.reopen_reason } : {})
  };
}
