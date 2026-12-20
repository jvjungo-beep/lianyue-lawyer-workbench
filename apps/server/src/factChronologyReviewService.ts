import fs from 'node:fs';
import path from 'node:path';
import {
  FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
  type FactChronologyBatchView,
  type FactChronologyFinalizeRequest,
  type FactChronologyFinalizeResult,
  type FactChronologyReviewRequest,
  type FactChronologyReviewResult
} from '@litigation/shared';
import { runtimeConfig } from './config.js';
import { assertSafeLocalSqliteRoot } from './nutstoreGuard.js';
import { runLegalFactPython, parseSkillJsonOutput } from './factChronologyBridge.js';
import {
  FactChronologyError,
  getFactChronologyView,
  withFactCaseLock
} from './factChronologyService.js';
import {
  FACT_REVIEW_CHECKLIST_KEYS,
  checkFactContentReview,
  computeFactRevisionDigest,
  factContentSourceDigests,
  readFactContentReview,
  readFactJson,
  readFactJsonl,
  readFactOutputCurrent,
  readFactPublicationManifest
} from './factChronologyGovernance.js';

function factBaseDir(): string {
  const base = path.join(runtimeConfig.caseStorageRoot, '.litigation_index', 'fact-chronology');
  assertSafeLocalSqliteRoot(base);
  return base;
}

function nowIso(): string {
  return new Date().toISOString();
}

function scrubLocalPaths(text: string): string {
  return String(text || '')
    .split(runtimeConfig.caseStorageRoot).join('<CASE_STORAGE_ROOT>')
    .slice(0, 500);
}

interface AuditEntry {
  action: 'review' | 'finalize' | 'export';
  outcome: 'success' | 'failed';
  batch_folder?: string;
  revision_id?: string;
  revision_digest?: string;
  reviewer_self_attested?: string;
  format?: string;
  code?: string;
  detail?: string;
}

/** 审计仅写本机私有 caseStorageRoot 内，不写坚果云、仓库或案件案卷。写审计失败不覆盖业务结果。 */
function appendFactAudit(caseId: string, entry: AuditEntry): void {
  try {
    const dir = path.join(factBaseDir(), caseId);
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      at: nowIso(),
      case_id: caseId,
      actor_type: 'self_attested_local_reviewer',
      ...entry
    });
    fs.appendFileSync(path.join(dir, 'workbench-audit.jsonl'), `${line}\n`, { encoding: 'utf-8', mode: 0o600 });
  } catch { /* 审计是旁路；任何不可写都不应伪造业务成功或覆盖原错误 */ }
}

async function audited<T>(
  caseId: string,
  base: Omit<AuditEntry, 'outcome'>,
  task: () => Promise<T>,
  successFields?: (result: T) => Partial<AuditEntry>
): Promise<T> {
  try {
    const result = await task();
    appendFactAudit(caseId, { ...base, ...(successFields?.(result) || {}), outcome: 'success' });
    return result;
  } catch (error) {
    const failure = error instanceof FactChronologyError ? error : null;
    appendFactAudit(caseId, {
      ...base,
      outcome: 'failed',
      ...(failure ? { code: failure.code } : {}),
      detail: scrubLocalPaths(error instanceof Error ? error.message : String(error))
    });
    throw error;
  }
}

function safeBatchFolder(value: unknown): string {
  const folder = typeof value === 'string' ? value.trim() : '';
  if (!folder || folder !== path.basename(folder) || /[\\/]/.test(folder) || folder === '.' || folder === '..' || !folder.startsWith('输入案件事实-')) {
    throw new FactChronologyError('批次目录名非法', 400, 'FACT_BATCH_INVALID');
  }
  return folder;
}

function safeRevisionId(value: unknown): string {
  const revisionId = typeof value === 'string' ? value.trim() : '';
  if (!/^r\d{6}$/.test(revisionId)) throw new FactChronologyError('修订号非法', 400, 'FACT_REVISION_INVALID');
  return revisionId;
}

function requireDigest(value: unknown): string {
  const digest = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw new FactChronologyError('缺少有效的候选修订摘要，请刷新候选后重试', 400, 'FACT_REVISION_DIGEST_REQUIRED');
  }
  return digest;
}

function getBatchOrThrow(caseId: string, batchFolder: string): FactChronologyBatchView {
  const batch = getFactChronologyView(caseId).batches.find((item) => item.batchFolder === batchFolder);
  if (!batch) throw new FactChronologyError('事实梳理批次不存在或尚无修订', 404, 'FACT_BATCH_NOT_FOUND');
  return batch;
}

function assertCurrentCandidate(
  batch: FactChronologyBatchView,
  revisionId: string,
  expectedDigest: string
): void {
  if (batch.revisionId !== revisionId || batch.revisionDigest !== expectedDigest) {
    throw new FactChronologyError(
      '事实候选已变化，页面确认的修订摘要已过期；请刷新并重新阅读、复核当前候选',
      409,
      'FACT_REVISION_STALE'
    );
  }
  if (batch.status !== 'ready' && batch.status !== 'partial') {
    throw new FactChronologyError('当前修订尚未成为可复核候选（需为 ready 或 partial）', 409, 'FACT_REVISION_NOT_REVIEWABLE');
  }
}

function lastErrorLine(text: string): string {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return scrubLocalPaths(lines[lines.length - 1] || '');
}

/**
 * 单批事实复核：必须由调用者显式提交完整逐项清单、实际复核人、固定确认语与当前修订摘要。
 * 只写内容复核记录，不改 Q/P/F/R，不封存，不导出。自署人并不等于身份认证。
 */
export async function reviewFactChronology(
  caseId: string,
  rawBatchFolder: string,
  request: Partial<FactChronologyReviewRequest>
): Promise<FactChronologyReviewResult> {
  return withFactCaseLock(caseId, async () => {
    const base: Omit<AuditEntry, 'outcome'> = {
      action: 'review',
      batch_folder: typeof rawBatchFolder === 'string' ? rawBatchFolder.slice(0, 140) : '',
      revision_id: typeof request?.revisionId === 'string' ? request.revisionId.slice(0, 40) : '',
      reviewer_self_attested: typeof request?.reviewer === 'string' ? request.reviewer.trim().slice(0, 80) : ''
    };
    return audited(caseId, base, async () => {
      const batchFolder = safeBatchFolder(rawBatchFolder);
      const revisionId = safeRevisionId(request?.revisionId);
      const expectedDigest = requireDigest(request?.expectedRevisionDigest);
      const reviewer = typeof request?.reviewer === 'string' ? request.reviewer.trim() : '';
      if (!reviewer || reviewer.length > 80) {
        throw new FactChronologyError('必须填写实际复核人姓名（最多 80 字）', 400, 'FACT_REVIEWER_REQUIRED');
      }
      const confirmation = typeof request?.confirmation === 'string' ? request.confirmation.trim() : '';
      if (confirmation !== FACT_CHRONOLOGY_REVIEW_CONFIRMATION) {
        throw new FactChronologyError('必须完整填写固定确认语，不能只勾选或省略确认内容', 400, 'FACT_CONFIRMATION_MISMATCH');
      }
      const checklist = request?.checklist;
      if (!checklist || typeof checklist !== 'object' || Array.isArray(checklist) ||
          FACT_REVIEW_CHECKLIST_KEYS.some((key) => (checklist as Record<string, unknown>)[key] !== true)) {
        throw new FactChronologyError('复核清单必须逐项确认并全部为真，不能复用上次结果', 400, 'FACT_REVIEW_CHECKLIST_INCOMPLETE');
      }
      const notes = typeof request?.notes === 'string' ? request.notes.trim() : '';
      if (notes.length > 2000) throw new FactChronologyError('复核备注过长（最多 2000 字）', 400, 'FACT_REVIEW_NOTES_TOO_LONG');

      const batch = getBatchOrThrow(caseId, batchFolder);
      assertCurrentCandidate(batch, revisionId, expectedDigest);
      if (batch.finalized) {
        throw new FactChronologyError('当前修订已经封存，不得补写或覆盖语义复核记录', 409, 'FACT_ALREADY_FINALIZED');
      }

      const result = await runLegalFactPython(
        'scripts/stage_runner.py',
        [
          'review', '--case-root', path.join(factBaseDir(), caseId), '--batch', batchFolder,
          '--revision', revisionId, '--reviewer', reviewer, '--confirmation', FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
          ...(notes ? ['--notes', notes] : [])
        ],
        { timeoutMs: 120_000 }
      );
      if (result.exitCode !== 0) {
        throw new FactChronologyError(
          `记录语义复核失败：${lastErrorLine(result.stderr) || lastErrorLine(result.stdout) || `退出码 ${result.exitCode}`}`,
          422,
          'FACT_REVIEW_REJECTED'
        );
      }
      try { parseSkillJsonOutput(result.stdout); } catch { /* 回读文件为唯一真源，以下重新核验 */ }

      const caseDir = path.join(factBaseDir(), caseId);
      const batchDir = path.join(caseDir, batchFolder);
      const revisionAbs = path.join(batchDir, 'work', 'revisions', revisionId);
      const digests = factContentSourceDigests(revisionAbs);
      const digest = computeFactRevisionDigest(revisionAbs);
      if (digest !== expectedDigest) {
        throw new FactChronologyError('复核期间候选来源发生变化，复核记录未确认为当前候选', 409, 'FACT_REVISION_STALE');
      }
      const record = readFactContentReview(revisionAbs);
      const check = checkFactContentReview(record, digests);
      if (!check.valid) {
        throw new FactChronologyError(`复核记录回读校验失败：${check.reasons.join('；')}`, 500, 'FACT_REVIEW_VERIFY_FAILED');
      }
      return {
        ok: true as const,
        revisionId,
        revisionDigest: digest,
        reviewer: String(record?.reviewer || reviewer),
        reviewedAt: String(record?.reviewed_at || ''),
        reviewed: true as const
      };
    }, (result) => ({ revision_digest: result.revisionDigest, reviewer_self_attested: result.reviewer }));
  });
}

/**
 * 显式确认封存单个批次的最新修订。复核记录缺失、摘要过期、来源变化或任何校验错误均由技能
 * finalize 门禁拒绝；成功后生成 output/current.json 与封存 manifest。
 */
export async function finalizeFactChronology(
  caseId: string,
  rawBatchFolder: string,
  request: Partial<FactChronologyFinalizeRequest>
): Promise<FactChronologyFinalizeResult> {
  return withFactCaseLock(caseId, async () => {
    const base: Omit<AuditEntry, 'outcome'> = {
      action: 'finalize',
      batch_folder: typeof rawBatchFolder === 'string' ? rawBatchFolder.slice(0, 140) : '',
      revision_id: typeof request?.revisionId === 'string' ? request.revisionId.slice(0, 40) : ''
    };
    return audited(caseId, base, async () => {
      const batchFolder = safeBatchFolder(rawBatchFolder);
      const revisionId = safeRevisionId(request?.revisionId);
      const expectedDigest = requireDigest(request?.expectedRevisionDigest);
      if (request?.confirm !== true) {
        throw new FactChronologyError('封存必须先经过独立二次确认（confirm=true）', 400, 'FACT_FINALIZE_CONFIRM_REQUIRED');
      }
      const batch = getBatchOrThrow(caseId, batchFolder);
      assertCurrentCandidate(batch, revisionId, expectedDigest);
      if (batch.finalized) {
        throw new FactChronologyError('当前修订已经封存，不得重复封存', 409, 'FACT_ALREADY_FINALIZED');
      }
      if (!batch.reviewed) {
        throw new FactChronologyError('尚未完成绑定当前摘要的独立语义复核，不能封存', 409, 'FACT_NOT_REVIEWED');
      }

      const caseDir = path.join(factBaseDir(), caseId);
      const batchDir = path.join(caseDir, batchFolder);
      const revisionAbs = path.join(batchDir, 'work', 'revisions', revisionId);
      const digests = factContentSourceDigests(revisionAbs);
      const currentDigest = computeFactRevisionDigest(revisionAbs);
      if (currentDigest !== expectedDigest) {
        throw new FactChronologyError('封存前候选来源已变化，请重新复核', 409, 'FACT_REVISION_STALE');
      }
      const reviewCheck = checkFactContentReview(readFactContentReview(revisionAbs), digests);
      if (!reviewCheck.valid) {
        throw new FactChronologyError(`语义复核记录与当前候选不一致：${reviewCheck.reasons.join('；')}`, 409, 'FACT_REVIEW_STALE');
      }

      const result = await runLegalFactPython(
        'scripts/stage_runner.py',
        [
          'finalize', '--case-root', caseDir, '--batch', batchFolder, '--revision', revisionId
        ],
        { timeoutMs: 180_000 }
      );
      if (result.exitCode !== 0) {
        const detail = lastErrorLine(result.stderr) || lastErrorLine(result.stdout) || `退出码 ${result.exitCode}`;
        if (/已封存/.test(detail)) throw new FactChronologyError('当前修订已经封存，不得重复封存', 409, 'FACT_ALREADY_FINALIZED');
        if (/语义复核|复核/.test(detail)) throw new FactChronologyError(`封存被复核门禁拒绝：${detail}`, 409, 'FACT_REVIEW_STALE');
        throw new FactChronologyError(`封存校验未通过：${detail}`, 422, 'FACT_FINALIZE_REJECTED');
      }
      const parsed = parseSkillJsonOutput<{ revision_id?: string; status?: string; digest?: string }>(result.stdout);
      const manifest = readFactPublicationManifest(revisionAbs);
      const current = readFactOutputCurrent(batchDir);
      const finalDigest = String(manifest.publication_digest || parsed.digest || '');
      if (
        manifest.finalized !== true || !finalDigest ||
        parsed.revision_id !== revisionId || current?.revision_id !== revisionId ||
        current?.revision_digest !== finalDigest
      ) {
        throw new FactChronologyError('封存后回读的 manifest/output/current.json 不一致', 500, 'FACT_FINALIZE_VERIFY_FAILED');
      }
      const after = getBatchOrThrow(caseId, batchFolder);
      if (after.revisionId !== revisionId || after.revisionDigest !== expectedDigest || !after.exportAvailable) {
        throw new FactChronologyError('封存后候选回读未通过完整性校验', 500, 'FACT_FINALIZE_VERIFY_FAILED');
      }
      const status = manifest.status === 'partial' ? 'partial' : 'ready';
      return {
        ok: true as const,
        revisionId,
        status,
        publicationDigest: finalDigest,
        finalizedAt: String(manifest.finalized_at || ''),
        finalized: true as const
      };
    }, (result) => ({ revision_digest: result.publicationDigest }));
  });
}

export interface FactChronologyExportPayload {
  content: Buffer;
  fileName: string;
  mimeType: string;
  revisionDigest: string;
  publicationDigest: string;
}

function safeExportReportName(name: unknown): string {
  const value = typeof name === 'string' ? name : '';
  if (!value || value !== path.basename(value) || /[\\/]/.test(value) || !value.endsWith('案情大事记.md')) {
    throw new FactChronologyError('封存报告文件名无效', 500, 'FACT_EXPORT_REPORT_INVALID');
  }
  return value;
}

/**
 * 仅导出已封存且与页面修订摘要一致的批次。JSON 包包含 chronology、Q/P/F/R、覆盖账、复核与校验结果；
 * Markdown 为封存修订的原始大事记。不导出临时目录、密钥或未封存候选。
 */
export async function exportFactChronologyBatch(
  caseId: string,
  rawBatchFolder: string,
  rawRevisionId: string,
  rawExpectedDigest: string,
  rawFormat: string
): Promise<FactChronologyExportPayload> {
  return withFactCaseLock(caseId, async () => {
    const format = rawFormat === 'markdown' ? 'markdown' : rawFormat === 'json' ? 'json' : '';
    const base: Omit<AuditEntry, 'outcome'> = {
      action: 'export',
      batch_folder: typeof rawBatchFolder === 'string' ? rawBatchFolder.slice(0, 140) : '',
      revision_id: typeof rawRevisionId === 'string' ? rawRevisionId.slice(0, 40) : '',
      revision_digest: typeof rawExpectedDigest === 'string' ? rawExpectedDigest.slice(0, 80) : '',
      format: format || rawFormat.slice(0, 20)
    };
    return audited(caseId, base, async () => {
      if (!format) throw new FactChronologyError('导出格式仅支持 json 或 markdown', 400, 'FACT_EXPORT_FORMAT_INVALID');
      const batchFolder = safeBatchFolder(rawBatchFolder);
      const revisionId = safeRevisionId(rawRevisionId);
      const expectedDigest = requireDigest(rawExpectedDigest);
      const batch = getBatchOrThrow(caseId, batchFolder);
      if (!batch.finalized) {
        throw new FactChronologyError('当前批次修订尚未封存，不能导出确认版；候选页仅可查看', 409, 'FACT_NOT_FINALIZED');
      }
      if (batch.revisionId !== revisionId || batch.revisionDigest !== expectedDigest) {
        throw new FactChronologyError('页面修订摘要不是当前已封存修订，不能导出确认版', 409, 'FACT_REVISION_STALE');
      }
      if (batch.reviewStale || !batch.reviewed) {
        throw new FactChronologyError('已封存修订的复核摘要不一致，拒绝导出', 409, 'FACT_REVIEW_STALE');
      }
      if (!batch.exportAvailable) {
        throw new FactChronologyError('封存状态、完整性摘要或 output/current.json 不一致，拒绝导出', 409, 'FACT_NOT_FINALIZED');
      }

      const caseDir = path.join(factBaseDir(), caseId);
      const batchDir = path.join(caseDir, batchFolder);
      const revisionAbs = path.join(batchDir, 'work', 'revisions', revisionId);
      const currentDigest = computeFactRevisionDigest(revisionAbs);
      if (currentDigest !== expectedDigest || currentDigest !== batch.revisionDigest) {
        throw new FactChronologyError('封存后来源摘要发生变化，拒绝导出', 409, 'FACT_REVISION_STALE');
      }
      const manifest = readFactPublicationManifest(revisionAbs);
      const current = readFactOutputCurrent(batchDir);
      const publicationDigest = String(manifest.publication_digest || '');
      if (
        manifest.finalized !== true || !publicationDigest ||
        current?.revision_id !== revisionId || current?.revision_digest !== publicationDigest ||
        current?.status !== manifest.status
      ) {
        throw new FactChronologyError('封存 manifest 与 output/current.json 不一致，拒绝导出', 409, 'FACT_EXPORT_INTEGRITY_FAILED');
      }
      const record = readFactContentReview(revisionAbs);
      const reviewCheck = checkFactContentReview(record, factContentSourceDigests(revisionAbs));
      if (!reviewCheck.valid) {
        throw new FactChronologyError(`封存复核记录校验失败：${reviewCheck.reasons.join('；')}`, 409, 'FACT_REVIEW_STALE');
      }
      const reportName = safeExportReportName(current.report);
      const reportPath = path.join(batchDir, 'output', reportName);
      let reportText = '';
      try { reportText = fs.readFileSync(reportPath, 'utf-8'); } catch {
        throw new FactChronologyError('封存报告不存在，拒绝导出', 409, 'FACT_EXPORT_INTEGRITY_FAILED');
      }
      if (reportText !== fs.readFileSync(path.join(revisionAbs, reportName), 'utf-8')) {
        throw new FactChronologyError('封存报告与修订内报告不一致，拒绝导出', 409, 'FACT_EXPORT_INTEGRITY_FAILED');
      }

      const suffix = `fact-chronology-${revisionId}.${format === 'json' ? 'json' : 'md'}`;
      const baseName = `事实梳理确认版_${batchFolder}_${revisionId}`;
      if (format === 'markdown') {
        const reviewerLabel = String(record?.reviewer || '').replace(/[\r\n]+/g, ' ').trim() || '（未记录）';
        const reviewedAtLabel = String(record?.reviewed_at || '').trim() || '（未记录）';
        const partialNotice = manifest.status === 'partial'
          ? '当前修订状态为 partial（部分待核），封存不等于全部事实已核实；残余 warnings 仍保留。'
          : '';
        const attestationHeader = `> 复核声明：本确认版为律师本机自署复核记录（复核人：${reviewerLabel}；复核时间：${reviewedAtLabel}），不等同于账号、执业身份或电子签章认证。${partialNotice}\n\n`;
        return {
          content: Buffer.from(attestationHeader + reportText, 'utf-8'),
          fileName: `${baseName}.md`,
          mimeType: 'text/markdown; charset=utf-8',
          revisionDigest: currentDigest,
          publicationDigest
        };
      }

      const excerpts = batch.excerpts || readFactJsonl(path.join(revisionAbs, 'excerpts.jsonl'));
      const clickableRefs = excerpts.filter((excerpt) => Boolean(excerpt.source_citation?.ref)).length;
      const bundle = {
        schemaVersion: 1,
        exportKind: 'fact-chronology-confirmed-batch',
        exportedAt: nowIso(),
        caseId,
        batchFolder,
        revisionId,
        revisionDigest: currentDigest,
        publicationDigest,
        status: manifest.status,
        finalizedAt: manifest.finalized_at || '',
        review: {
          reviewer: record?.reviewer || '',
          reviewedAt: record?.reviewed_at || '',
          confirmation: record?.confirmation || '',
          notes: record?.notes || '',
          scope: record?.scope || 'batch',
          attestation: 'self_attested_local',
          identityVerified: false
        },
        sourceCitationContract: {
          schemaVersion: 1,
          refSyntax: '[[ref:<docId>#page=<1-based-physical-page>|<documentName>·P<page>]]',
          totalExcerpts: excerpts.length,
          clickableRefs,
          noRefPolicy: '缺少唯一登记文档或物理页锚点时 ref=null；仅保留 material_id/locator/block_ids，不伪造可点击引用'
        },
        chronology: readFactJson(path.join(revisionAbs, 'chronology.json'), null),
        excerpts,
        persons: readFactJson(path.join(revisionAbs, 'persons.json'), []),
        facts: readFactJsonl(path.join(revisionAbs, 'facts.jsonl')),
        relations: readFactJsonl(path.join(revisionAbs, 'relations.jsonl')),
        coverage: readFactJson(path.join(revisionAbs, 'coverage.json'), null),
        validation: readFactJson(path.join(revisionAbs, 'validation.json'), null),
        report: reportText
      };
      return {
        content: Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf-8'),
        fileName: `${baseName}.json`,
        mimeType: 'application/json; charset=utf-8',
        revisionDigest: currentDigest,
        publicationDigest
      };
    });
  });
}
