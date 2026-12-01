import test from 'node:test';
import assert from 'node:assert/strict';
import { INBOX_FOLDER_PATH } from '@litigation/shared';
import type { CaseDocument, CaseSummary, DeadlineRecord } from '@litigation/shared';
import { filterPendingReviewDocuments, getOverduePendingItems, getPendingReviewCases } from './dashboardReview';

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
