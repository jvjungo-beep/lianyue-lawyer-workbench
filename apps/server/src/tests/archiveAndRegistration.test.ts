import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ArchiveProposalItem, CaseDocument, ChatMessageRecord } from '@litigation/shared';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-archive-consistency-')));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  getDb,
  getCaseRow,
  getDocument,
  insertChatMessage,
  listChatMessages,
  recordArchiveAction,
  upsertDocument
} = await import('../db.js');
const app = await createApp();

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

const inbox = '06_待确认收件箱/待人工复核归档';
const archived = '02_我方提交材料/01_诉状与核心文书';

function proposal(docId: string, fileName: string, autoApplied: boolean): ArchiveProposalItem {
  return {
    docId,
    originalFileName: fileName,
    suggestedFileName: fileName,
    currentFolderPath: autoApplied ? archived : inbox,
    targetFolderPath: autoApplied ? archived : inbox,
    docType: '虚构材料',
    partyRole: 'unknown',
    docDate: '',
    summary: '',
    confidence: 0.9,
    reason: '虚构回归测试',
    autoApplied,
    needsReview: !autoApplied,
    status: autoApplied ? 'confirmed' : 'pending'
  };
}

function fixture(label: string, autoApplied = false) {
  const created = createNewCase({ caseName: `虚构${label}案件` });
  const caseId = created.profile.caseId;
  const fileName = `${label}.txt`;
  const folder = autoApplied ? archived : inbox;
  const relPath = `${folder}/${fileName}`;
  const absPath = path.join(created.rootPath, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `虚构${label}正文`);
  const now = new Date().toISOString();
  const doc: CaseDocument = {
    id: `doc_${label}`, caseId, folderPath: folder, fileName, originalFileName: fileName,
    relPath, ext: '.txt', mimeType: 'text/plain', sizeBytes: fs.statSync(absPath).size,
    sha256: label.padEnd(64, 'x').slice(0, 64), pageCount: 1, parseStatus: 'ready',
    isArchived: autoApplied, needsReview: !autoApplied, createdAt: now, updatedAt: now
  };
  upsertDocument(doc);
  const batchId = `batch_${label}`;
  const messageId = `msg_${label}`;
  insertChatMessage({
    id: messageId, caseId, role: 'assistant', content: '虚构归档确认卡',
    metadata: { type: 'archive_batch', batchId, proposals: [proposal(doc.id, fileName, autoApplied)] },
    createdAt: now
  } as ChatMessageRecord);
  return { ...created, caseId, doc, batchId, messageId, absPath };
}

test('archive confirm 强制案件、材料、确认卡和批次一致，源文件缺失返回 409 且不改索引', async () => {
  const first = fixture('confirm-a');
  const other = fixture('confirm-other');
  const wrongCase = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: `/api/cases/${other.caseId}/archive/confirm`,
    payload: { docId: first.doc.id, messageId: first.messageId, batchId: first.batchId, targetFolderPath: archived }
  });
  assert.equal(wrongCase.statusCode, 409);
  assert.equal(getDocument(first.doc.id)?.folderPath, inbox);

  const wrongMessage = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: `/api/cases/${first.caseId}/archive/confirm`,
    payload: { docId: first.doc.id, messageId: other.messageId, batchId: first.batchId, targetFolderPath: archived }
  });
  assert.equal(wrongMessage.statusCode, 409);

  fs.rmSync(first.absPath);
  const missing = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: `/api/cases/${first.caseId}/archive/confirm`,
    payload: { docId: first.doc.id, messageId: first.messageId, batchId: first.batchId, targetFolderPath: archived }
  });
  assert.equal(missing.statusCode, 409);
  assert.equal(getDocument(first.doc.id)?.folderPath, inbox);
});

test('archive revert 逐条记录结果，部分源文件缺失返回 409 且绝不把整批标记 reverted', async () => {
  const first = fixture('revert-a', true);
  const second = fixture('revert-b', true);
  // Put both history rows on one case/card/batch, while retaining separate physical documents.
  const db = getDb();
  db.prepare('DELETE FROM chat_messages WHERE id=?').run(second.messageId);
  db.prepare('UPDATE documents SET case_id=? WHERE id=?').run(first.caseId, second.doc.id);
  const secondAbs = path.join(first.rootPath, ...second.doc.relPath.split('/'));
  fs.mkdirSync(path.dirname(secondAbs), { recursive: true });
  fs.copyFileSync(second.absPath, secondAbs);
  const batchId = 'batch_revert_shared';
  const messageId = 'msg_revert_shared';
  const now = new Date().toISOString();
  insertChatMessage({
    id: messageId, caseId: first.caseId, role: 'assistant', content: '两条虚构自动归档',
    metadata: { type: 'archive_batch', batchId, proposals: [
      { ...proposal(first.doc.id, first.doc.fileName, true), status: 'confirmed' },
      { ...proposal(second.doc.id, second.doc.fileName, true), status: 'confirmed' }
    ] }, createdAt: now
  });
  recordArchiveAction({ id: 'history-revert-a', caseId: first.caseId, batchId, docId: first.doc.id,
    fromFolder: inbox, fromFileName: first.doc.fileName, toFolder: archived, toFileName: first.doc.fileName });
  recordArchiveAction({ id: 'history-revert-b', caseId: first.caseId, batchId, docId: second.doc.id,
    fromFolder: inbox, fromFileName: second.doc.fileName, toFolder: archived, toFileName: second.doc.fileName });
  fs.rmSync(secondAbs);

  const response = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: `/api/cases/${first.caseId}/archive/revert`, payload: { batchId, messageId }
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().revertedCount, 1);
  assert.equal(response.json().failed.length, 1);
  assert.equal(db.prepare("SELECT status FROM archive_history WHERE id='history-revert-a'").get()?.status, 'reverted');
  assert.equal(db.prepare("SELECT status FROM archive_history WHERE id='history-revert-b'").get()?.status, 'applied');
  const card = listChatMessages(first.caseId).find(item => item.id === messageId);
  assert.equal(card?.metadata?.proposals?.find(item => item.docId === first.doc.id)?.status, 'reverted');
  assert.notEqual(card?.metadata?.proposals?.find(item => item.docId === second.doc.id)?.status, 'reverted');
});

test('节点状态路由要求版本，取消后旧完成返回 409 并保持取消状态', async () => {
  const created = createNewCase({ caseName: '节点路由版本测试案' });
  const { createDeadline, getDeadline } = await import('../workflowService.js');
  const deadline = createDeadline({ caseId: created.profile.caseId, eventType: '其他', title: '路由节点', eventDate: '2099-01-01' });
  const missing = await app.inject({ method: 'PATCH', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    url: `/api/deadlines/${deadline.id}`, payload: { status: 'cancelled' } });
  assert.equal(missing.statusCode, 400);
  const cancelled = await app.inject({ method: 'PATCH', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    url: `/api/deadlines/${deadline.id}`, payload: { status: 'cancelled', expectedUpdatedAt: deadline.updatedAt } });
  assert.equal(cancelled.statusCode, 200);
  const late = await app.inject({ method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    url: `/api/deadlines/${deadline.id}/complete`, payload: { result: '迟到完成', expectedUpdatedAt: deadline.updatedAt } });
  assert.equal(late.statusCode, 409);
  assert.equal(getDeadline(deadline.id)?.status, 'cancelled');
});

test('扫描批量登记返回逐件成功/失败结果，坏目录不会制造半条案件记录或模糊的整体失败', async () => {
  const good = path.join(root, '虚构可登记目录');
  fs.mkdirSync(good);
  const response = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: '/api/scan/register', payload: { items: [
      { absPath: good, caseName: '虚构批量好案件', category: 'civil' },
      { absPath: path.join(root, '不存在的坏目录'), caseName: '虚构批量坏案件', category: 'civil' }
    ] }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().registeredCount, 1);
  assert.equal(response.json().failedCount, 1);
  assert.equal(response.json().results.length, 2);
  assert.ok(response.json().results[1].error);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM cases WHERE name='虚构批量坏案件'").get()?.n, 0);
});

test('扫描登记拒绝独立合同审查，并把非诉合同审查改成常年顾问', async () => {
  const reviewDir = path.join(root, '岩羊工贸采购及销售合同审查');
  const disputeDir = path.join(root, '买卖合同审查纠纷');
  fs.mkdirSync(reviewDir);
  fs.mkdirSync(disputeDir);
  const response = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: '/api/scan/register',
    payload: { items: [
      { absPath: reviewDir, caseName: '岩羊工贸采购及销售合同审查', category: 'non_litigation' },
      { absPath: disputeDir, caseName: '买卖合同审查纠纷', category: 'non_litigation' }
    ] }
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.results[0].status, 'failed');
  assert.match(body.results[0].error, /不是独立案件/);
  assert.equal(body.results[1].status, 'registered');
  assert.equal(getCaseRow(body.results[1].caseId)?.profile.businessCategory, 'retainer');
});


test('扫描登记继承未收案与已结案母文件夹标记，子文件夹不会登记为在办', async () => {
  const unacceptedCase = path.join(root, '【未收案】', '分组', '未收案子文件夹虚构案件');
  fs.mkdirSync(unacceptedCase, { recursive: true });
  const unacceptedResponse = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: '/api/scan/register',
    payload: { items: [{ absPath: unacceptedCase, caseName: '未收案母文件夹登记测试案', category: 'civil' }] }
  });
  assert.equal(unacceptedResponse.statusCode, 200);
  const unacceptedCaseId = unacceptedResponse.json().results[0].caseId as string;
  assert.equal(getCaseRow(unacceptedCaseId)?.profile.workStatus, 'preparing');
  assert.equal(getCaseRow(unacceptedCaseId)?.profile.stage, '诉讼/仲裁');

  const closedCase = path.join(root, '【已结案】', '分组', '已结案子文件夹虚构案件');
  fs.mkdirSync(closedCase, { recursive: true });
  const closedResponse = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: '/api/scan/register',
    payload: { items: [{ absPath: closedCase, caseName: '已结案母文件夹登记测试案', category: 'civil' }] }
  });
  assert.equal(closedResponse.statusCode, 200);
  const closedCaseId = closedResponse.json().results[0].caseId as string;
  assert.equal(getCaseRow(closedCaseId)?.profile.workStatus, 'pending_archive');
  assert.equal(getCaseRow(closedCaseId)?.profile.stage, '已结案');
});

test('扫描登记由服务端按完整路径补判已结案，不依赖浏览器提交 closed', async () => {
  const closedCase = path.join(root, '服务端已结案目录', '子目录中的虚构案件');
  fs.mkdirSync(closedCase, { recursive: true });
  const response = await app.inject({
    method: 'POST', headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' }, url: '/api/scan/register',
    payload: { items: [{ absPath: closedCase, caseName: '服务端路径补判结案案', category: 'civil' }] }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().registeredCount, 1);
  const caseId = response.json().results[0].caseId as string;
  const row = getCaseRow(caseId);
  assert.equal(row?.profile.stage, '已结案');
  assert.equal(row?.profile.workStatus, 'pending_archive');
  assert.equal(row?.rootPath, closedCase);
});
