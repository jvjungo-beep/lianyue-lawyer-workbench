import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import type { CaseDocument, DocumentPage, PartyPosition, ProfileExtractionField } from '@litigation/shared';
import { inspectSafeCasePath, readSafeCaseFile } from '../../caseFiles.js';
import { splitPlainTextByLines } from '../../docParser.js';

export const MAX_PROFILE_DISK_BYTES = 20 * 1024 * 1024;
export interface ProfileSourceVersion { sha: string; stamp: string }
export interface ProfileSourceSnapshot extends ProfileSourceVersion { pages?: DocumentPage[] }
export interface CandidateBasis extends ProfileSourceVersion { context: string }

export function fileStamp(stat: Stats): string {
  return createHash('sha256').update([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')).digest('hex');
}

/** 文件状态未变时可沿用上次摘要。同步只改了文件时间时，以复读后的字节为准。 */
export function profileSourceVersion(
  rootPath: string, source: string, doc?: CaseDocument, previous?: ProfileSourceVersion, readText = false
): ProfileSourceSnapshot | undefined {
  try {
    if (doc && doc.relPath.replace(/\\/g, '/').normalize('NFC') !== source.normalize('NFC')) return;
    const stat = inspectSafeCasePath(rootPath, source, 'file')!.stat;
    if (doc && stat.size !== doc.sizeBytes) return;
    const stamp = fileStamp(stat);
    if (readText && stat.size > MAX_PROFILE_DISK_BYTES) return;
    if (!readText && previous?.stamp === stamp) {
      return doc && previous.sha !== doc.sha256 ? undefined : { sha: previous.sha, stamp };
    }
    const snapshot = readSafeCaseFile(rootPath, source);
    const sha = snapshot.sourceSha;
    if (doc && sha !== doc.sha256) return;
    if (readText) return { sha, stamp, pages: splitPlainTextByLines(snapshot.buffer.toString('utf-8')) };
    return { sha, stamp };
  } catch {
    return;
  }
}

/** 仅当事人受我方地位影响，原被告互换不影响独立第三人的归属。 */
export function partyGrouping(field: ProfileExtractionField, position: PartyPosition): string {
  if (field === 'ourParties' || field === 'opponentParties') return position || 'unknown';
  if (field === 'thirdParties') return position === 'third_party' ? 'ours' : 'third';
  return '';
}

export function candidateBasis(
  version: ProfileSourceVersion, pageText: string | undefined, field: ProfileExtractionField, position: PartyPosition
): CandidateBasis {
  const context = createHash('sha256').update(JSON.stringify([pageText, partyGrouping(field, position)])).digest('hex');
  return { ...version, context };
}
