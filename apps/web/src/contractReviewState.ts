import type { CaseSummary, ContractReviewConversionResponse, ContractReviewRecord } from '@litigation/shared';

export function currentTransferCaseId(selected: string, cases: Pick<CaseSummary, 'id' | 'excluded'>[]) {
  return cases.some(item => !item.excluded && item.id === selected) ? selected : '';
}

export function projectNameError(value: string, kind: 'temporary' | 'retainer'): string {
  const name = value.trim();
  const label = kind === 'temporary' ? '临时项目名称' : '常年顾问容器名称';
  const limit = kind === 'temporary' ? 160 : 120;
  if (!name && kind === 'retainer') return `请填写${label}`;
  if (name.length > limit) return `${label}过长，请缩短至 ${limit} 个字符以内（部分特殊字符计为两个）`;
  if (/[\uD800-\uDFFF]/u.test(name)) return `${label}包含不完整的字符，请重新填写`;
  return '';
}

export function supplementAnswers(ids: string[], answers: ReadonlyMap<string, string>) {
  return ids.map(question_id => ({ question_id, answer: answers.get(question_id)?.trim() || '' }))
    .filter(item => item.answer.length > 0);
}

type ArtifactKind = ContractReviewConversionResponse['artifacts'][number]['kind'];
const FILE_LABELS: Record<ArtifactKind, string> = {
  original: '原件', redline: '修订版', clean: '清洁版', report: '底稿 JSON'
};

/** Historical writeback survives a missing local file. Presence also covers older records. */
export function hasRevisionHistory(review: ContractReviewRecord) {
  return Boolean(review.applied || review.appended || review.redlineSha256 || review.cleanSha256
    || review.redlineAvailable || review.cleanAvailable);
}

export function missingReviewFiles(review: ContractReviewRecord): string[] {
  const missing = [];
  if (hasRevisionHistory(review)) {
    if (!review.redlineAvailable) missing.push(FILE_LABELS.redline);
    if (!review.cleanAvailable) missing.push(FILE_LABELS.clean);
  }
  if (!review.reportAvailable) missing.push(FILE_LABELS.report);
  return missing;
}

export function transferSummary(kinds: ArtifactKind[]) {
  const counts = new Map<ArtifactKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) || 0) + 1);
  return [...counts].map(([kind, count]) => `${FILE_LABELS[kind]} ${count} 份`).join('、');
}

/** Keep an acknowledged upload or supplement visible even if the following refresh fails. */
export function prependReview(reviews: ContractReviewRecord[], review: ContractReviewRecord) {
  return [review, ...reviews.filter(item => item.id !== review.id)];
}

export function reviewAfterConversion(review: ContractReviewRecord, result: ContractReviewConversionResponse): ContractReviewRecord {
  if (review.tempProjectId !== result.tempProject.id) return review;
  return { ...review, tempProjectStatus: result.tempProject.status, caseId: result.caseId };
}

export function expectedTransfer(projectId: string, reviews: ContractReviewRecord[]) {
  const kinds: ArtifactKind[] = ['original'];
  for (const review of reviews) {
    if (review.tempProjectId !== projectId || review.status !== 'succeeded') continue;
    if (review.redlineAvailable) kinds.push('redline');
    if (review.cleanAvailable) kinds.push('clean');
    if (review.reportAvailable) kinds.push('report');
  }
  return transferSummary(kinds);
}

/** Manifest and section responses share one pane, while full reports and history load independently. */
export function createReviewRequests() {
  const versions = { history: 0, full: 0, parts: 0 };
  let selectedId: string | undefined;
  return {
    get selectedId() { return selectedId; },
    select(id: string | undefined) {
      if (selectedId === id) return false;
      selectedId = id;
      versions.full++;
      versions.parts++;
      return true;
    },
    begin(pane: keyof typeof versions, id?: string) {
      const version = ++versions[pane];
      return () => versions[pane] === version && (pane === 'history' || selectedId === id);
    }
  };
}
