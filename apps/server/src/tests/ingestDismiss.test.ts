import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ArchiveProposalItem, ChatMessageRecord } from '@litigation/shared';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-dismiss-'));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { upsertDocument, insertChatMessage, getDocument, listChatMessages } = await import('../db.js');
const app = await createApp();

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

interface Fixture {
  caseId: string;
  rootPath: string;
  messageId: string;
  docId: string;
  absPath: string;
  relPath: string;
}

function proposal(docId: string, name: string): ArchiveProposalItem {
  return {
    docId,
    originalFileName: name,
    suggestedFileName: name,
    currentFolderPath: '06_待确认收件箱/待人工复核归档',
    targetFolderPath: '06_待确认收件箱/待人工复核归档',
    docType: '劳动合同',
    partyRole: 'unknown',
    docDate: '',
    summary: '',
    confidence: 0.55,
    reason: '与本案关联性待核',
    autoApplied: false,
    needsReview: true,
    status: 'pending'
  };
}

function seedCase(label: string): Fixture {
  const created = createNewCase({ caseName: `${label}案` });
  const caseId = created.profile.caseId;
  const rootPath = created.rootPath;
  const name = '外部劳动合同.pdf';
  const relPath = `06_待确认收件箱/待人工复核归档/${name}`;
  const absPath = path.join(rootPath, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, 'fake scanned pdf');

  const docId = `doc_${label}_001`;
  const now = new Date().toISOString();
  upsertDocument({
    id: docId,
    caseId,
    folderPath: '06_待确认收件箱/待人工复核归档',
    fileName: name,
    originalFileName: name,
    relPath,
    ext: '.pdf',
    mimeType: 'application/pdf',
    sizeBytes: fs.statSync(absPath).size,
    sha256: `sha-${label}`,
    pageCount: 1,
    parseStatus: 'ready',
    parseMethod: 'deepseek_vision',
    isArchived: false,
    needsReview: true,
    createdAt: now,
    updatedAt: now
  });

  const messageId = `msg_${label}_batch`;
  const message: ChatMessageRecord = {
    id: messageId,
    caseId,
    role: 'assistant',
    content: '已处理 1 份材料：自动归档 0 份，待复核 1 份。',
    metadata: { type: 'archive_batch', batchId: `batch_${label}`, proposals: [proposal(docId, name)] },
    createdAt: now
  };
  insertChatMessage(message);
  return { caseId, rootPath, messageId, docId, absPath, relPath };
}

test('撤销收录：文件移入本机回收站、台账与索引清除、卡片标记为已撤销', async () => {
  const f = seedCase('rollback');
  assert.equal(fs.existsSync(f.absPath), true);
  assert.ok(getDocument(f.docId));

  const res = await app.inject({
    method: 'POST',
    url: `/api/cases/${f.caseId}/archive/dismiss`,
    headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    payload: { docIds: [f.docId], messageId: f.messageId }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().removedCount, 1);

  // The file is not deleted: it is recoverable from the on-disk trash.
  assert.equal(fs.existsSync(f.absPath), false);
  const trashDir = path.join(f.rootPath, '.litigation_index', 'trash');
  assert.equal(fs.readdirSync(trashDir).some((name) => name.includes(f.docId)), true);

  assert.ok(!getDocument(f.docId));
  const card = listChatMessages(f.caseId).find((m) => m.id === f.messageId);
  assert.equal(card?.metadata?.proposals?.[0].status, 'removed');
});

test('撤销收录：不允许删除不属于本次确认卡片或其它案件的材料', async () => {
  const f = seedCase('guard');

  // A second document in the same case, but not on the confirmation card.
  const otherId = 'doc_guard_other';
  const otherName = '其它材料.pdf';
  const otherRel = `06_待确认收件箱/待人工复核归档/${otherName}`;
  const otherAbs = path.join(f.rootPath, ...otherRel.split('/'));
  fs.writeFileSync(otherAbs, 'other');
  const now = new Date().toISOString();
  upsertDocument({
    id: otherId, caseId: f.caseId, folderPath: '06_待确认收件箱/待人工复核归档',
    fileName: otherName, originalFileName: otherName, relPath: otherRel,
    ext: '.pdf', mimeType: 'application/pdf', sizeBytes: 5, sha256: 'sha-other',
    pageCount: 1, parseStatus: 'ready', isArchived: false, needsReview: true,
    createdAt: now, updatedAt: now
  });

  const other = seedCase('othercase');
  const res = await app.inject({
    method: 'POST',
    url: `/api/cases/${f.caseId}/archive/dismiss`,
    headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    payload: { docIds: [otherId, other.docId, f.docId], messageId: f.messageId }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().removedCount, 1); // only the card's own document
  assert.ok(getDocument(otherId));
  assert.equal(fs.existsSync(otherAbs), true);
  assert.ok(getDocument(other.docId));
  assert.equal(fs.existsSync(other.absPath), true);
  assert.ok(!getDocument(f.docId));
});

test('撤销收录：空列表返回 400', async () => {
  const f = seedCase('empty');
  const res = await app.inject({
    method: 'POST',
    url: `/api/cases/${f.caseId}/archive/dismiss`,
    headers: { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' },
    payload: { docIds: [], messageId: f.messageId }
  });
  assert.equal(res.statusCode, 400);
});
