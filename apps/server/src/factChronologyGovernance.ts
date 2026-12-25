import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FACT_CHRONOLOGY_REVIEW_CHECKLIST,
  FACT_CHRONOLOGY_REVIEW_CONFIRMATION,
  type FactChronologyChecklistKey
} from '@litigation/shared';

/**
 * 与 legal-fact-chronology content_source_digests(batch) 保持同一组来源文件。
 * 两处必须一致；tests/factChronologyConstants.test.ts 会读取 Python 源码交叉校验。
 */
const FACTS_REVIEW_SOURCE_FILES = [
  'request.normalized.json',
  'submissions.json',
  'materials.json',
  'routes.json',
  'blocks.jsonl',
  'coverage.json',
  'excerpts.jsonl',
  'persons.json',
  'facts.jsonl',
  'relations.jsonl',
  'chronology.json'
] as const;

/** 由 shared 的唯一清单派生，禁止在这里另写一份 key 列表。 */
export const FACT_REVIEW_CHECKLIST_KEYS: readonly FactChronologyChecklistKey[] =
  FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => item.key);

export interface FactContentReviewRecord {
  scope?: string;
  status?: string;
  reviewer?: string;
  reviewed_at?: string;
  confirmation?: string;
  source_digests?: Record<string, string | null>;
  notes?: string;
}

export interface FactBatchOutputCurrent {
  revision_id?: string;
  revision_digest?: string;
  status?: string;
  report?: string;
  batch_id?: string;
  published_at?: string;
}

export interface FactPublicationManifest {
  finalized?: boolean;
  status?: string;
  finalized_at?: string;
  publication_digest?: string;
  content_review_status?: string;
  content_reviewer?: string;
  report?: string;
  parent_revision_id?: string;
}

function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256FileOrNull(absPath: string): string | null {
  try {
    if (!fs.statSync(absPath).isFile()) return null;
    return sha256(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

export function readFactJson<T>(absPath: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(absPath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

export function readFactJsonl<T>(absPath: string): T[] {
  try {
    return fs.readFileSync(absPath, 'utf-8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap((line) => {
        try { return [JSON.parse(line) as T]; } catch { return []; }
      });
  } catch {
    return [];
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonicalValue(record[key])]));
  }
  return value;
}

/** 仅用于摘要比较，不接受外部数据作为执行依据。 */
export function canonicalFactJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

/** 返回按文件名排序后的各来源摘要，形状与技能 content_review.source_digests 一致。 */
export function factContentSourceDigests(revisionAbs: string): Record<string, string | null> {
  const digests: Record<string, string | null> = {};
  for (const name of FACTS_REVIEW_SOURCE_FILES) {
    digests[name] = sha256FileOrNull(path.join(revisionAbs, name));
  }
  let reports: string[] = [];
  try {
    reports = fs.readdirSync(revisionAbs).filter((name) => name.endsWith('案情大事记.md')).sort();
  } catch { /* missing revision */ }
  digests.report = reports.length === 1 ? sha256FileOrNull(path.join(revisionAbs, reports[0])) : null;
  return digests;
}

export function factRevisionDigestFromSources(digests: Record<string, string | null>): string {
  return sha256(canonicalFactJson(digests));
}

export function computeFactRevisionDigest(revisionAbs: string): string {
  return factRevisionDigestFromSources(factContentSourceDigests(revisionAbs));
}

export function readFactContentReview(revisionAbs: string): FactContentReviewRecord | null {
  const record = readFactJson<FactContentReviewRecord | null>(
    path.join(revisionAbs, 'content_review.json'),
    null
  );
  return record && typeof record === 'object' && !Array.isArray(record) ? record : null;
}

export function readFactPublicationManifest(revisionAbs: string): FactPublicationManifest {
  const manifest = readFactJson<FactPublicationManifest | null>(
    path.join(revisionAbs, 'manifest.json'),
    null
  );
  return manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : {};
}

export function readFactOutputCurrent(batchDirAbs: string): FactBatchOutputCurrent | null {
  const current = readFactJson<FactBatchOutputCurrent | null>(
    path.join(batchDirAbs, 'output', 'current.json'),
    null
  );
  return current && typeof current === 'object' && !Array.isArray(current) ? current : null;
}

/**
 * 仅做 Node 侧可独立验证的复核记录结构/摘要绑定检查；最终封存仍由技能 Python 门禁再次校验。
 */
export function checkFactContentReview(record: FactContentReviewRecord | null, currentDigests: Record<string, string | null>): {
  valid: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (!record) return { valid: false, reasons: ['缺少独立语义复核记录'] };
  if (record.status !== 'passed' || record.scope !== 'batch') reasons.push('语义复核状态或范围无效');
  if (!String(record.reviewer || '').trim() || !record.reviewed_at) reasons.push('语义复核缺少复核人或时间');
  if (record.confirmation !== FACT_CHRONOLOGY_REVIEW_CONFIRMATION) reasons.push('语义复核确认语不匹配');
  if (!record.source_digests || canonicalFactJson(record.source_digests) !== canonicalFactJson(currentDigests)) {
    reasons.push('语义复核与当前结构化来源摘要不一致');
  }
  return { valid: reasons.length === 0, reasons };
}
