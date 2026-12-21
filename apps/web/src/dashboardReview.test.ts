import test from 'node:test';
import assert from 'node:assert/strict';
import { INBOX_FOLDER_PATH } from '@litigation/shared';
import type { CaseDocument, CaseSummary, DeadlineRecord } from '@litigation/shared';
import { filterPendingReviewDocuments, getOverduePendingItems, getPendingReviewCases, getSameDayHearingConflicts } from './dashboardReview';

function caseFixture(id: string, inboxCount: number, workStatus: CaseSummary['workStatus']): CaseSummary {
  return {
    id, name: id, caseNumber: '', court: '', ourPosition: 'plaintiff', workStatus,
    templateKey: 'civil_first', rootPath: `/tmp/${id}`, fileCount: 0, inboxCount,
    createdAt: '2026-01-01', updatedAt: '2026-01-01'
  };
}

function docFixture(id: string, folderPath: string, needsReview: boolean): CaseDocument {
  return {
    id, caseId: 'case_a', folderPath, fileName: `${id}.txt`, originalFileName: `${id}.txt`,
    relPath: `${folderPath}/${id}.txt`, ext: '.txt', mimeType: 'text/plain', sizeBytes: 1,
    sha256: 'x'.repeat(64), pageCount: 1, parseStatus: 'ready', isArchived: !needsReview,
    needsReview, createdAt: '2026-01-01', updatedAt: '2026-01-01'
  };
}

function deadline(id: string, eventDate: string, status: DeadlineRecord['status']): DeadlineRecord {
  return { id, caseId: 'case_a', eventType: '其他', title: id, eventDate, status, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
}

test('案卷待复核按案件计数且覆盖准备、在办、待归档和已归档状态', () => {
  const queue = getPendingReviewCases([
    caseFixture('zero', 0, 'active'), caseFixture('preparing', 2, 'preparing'),
    caseFixture('active', 1, 'active'), caseFixture('pending', 4, 'pending_archive'),
    caseFixture('archived', 3, 'archived')
  ]);
  assert.deepEqual(queue.map((item) => item.id), ['preparing', 'active', 'pending', 'archived']);
  assert.equal(queue.length, 4, '不能误用材料总数 10');
});

test('展开队列只显示真实待复核登记材料：INBOX 或 needsReview', () => {
  const docs = [
    docFixture('inbox', INBOX_FOLDER_PATH, false),
    docFixture('review', '01_基础信息与代理手续', true),
    docFixture('normal', '01_基础信息与代理手续', false)
  ];
  assert.deepEqual(filterPendingReviewDocuments(docs).map((doc) => doc.id), ['inbox', 'review']);
});

test('逾期待办只保留昨天及更早且 pending，不混入办结、今天和未来', () => {
  const items = [
    deadline('yesterday', '2026-11-30', 'pending'), deadline('done', '2026-11-29', 'done'),
    deadline('today', '2026-12-01', 'pending'), deadline('future', '2026-12-02', 'pending'),
    deadline('unscheduled', '', 'pending')
  ];
  assert.deepEqual(getOverduePendingItems(items, '2026-12-01').map((item) => item.id), ['yesterday']);
  assert.deepEqual(getOverduePendingItems(items, ''), [], '加载时没有 today 不得伪造空结果');
});

test('同日庭期核对排除传票文书待办，并合并同案同时间的重复传票', () => {
  const items: DeadlineRecord[] = [
    { ...deadline('doc1', '2026-12-19', 'pending'), caseId: 'case_ljz', eventType: '法院文书', title: '处理法院文书：开庭传票' },
    { ...deadline('doc2', '2026-12-19', 'pending'), caseId: 'case_ljz', eventType: '法院文书', title: '处理法院文书：开庭传票' },
    { ...deadline('h1', '2027-01-05', 'pending'), caseId: 'case_ljz', eventType: '开庭', title: '开庭：梁建忠', eventTime: '14:30', place: '第九法庭' },
    { ...deadline('h2', '2027-01-05', 'pending'), caseId: 'case_ljz', eventType: '开庭', title: '开庭：恒丰润', eventTime: '14:30', place: '第九法庭' },
    { ...deadline('h3', '2027-01-06', 'pending'), caseId: 'case_ljz', eventType: '法庭调查', title: '法庭调查', eventTime: '09:30' },
    { ...deadline('h4', '2027-01-06', 'pending'), caseId: 'case_other', eventType: '开庭', title: '另案开庭', eventTime: '09:30' }
  ];
  const groups = getSameDayHearingConflicts(items, '2026-12-19');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].map((item) => item.id), ['h3', 'h4']);
});
