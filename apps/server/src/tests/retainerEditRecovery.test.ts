import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-edit-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-edit-private-'));
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { generateRetainerDocuments } = await import('../retainerService.js');
const { generateRetainer342Documents } = await import('../retainer342Service.js');
const { getDb, getDocument, getDocumentPages } = await import('../db.js');
const { registerSystemRoutes } = await import('../routes/system.js');
const app = Fastify();
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
registerSystemRoutes(app);
const lawyer = createLawyer({ name: '合成甲律师', phone: '13800000101', title: '律师', isDefault: true });
const sql = getDb();
const reject = () => sql.exec("CREATE TEMP TRIGGER decline BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'synthetic'); END");
const allow = () => sql.exec('DROP TRIGGER decline');
const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

let seq = 0;
async function failedEdit(office: boolean, generate = generateRetainerDocuments) {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成登记案' + ++seq, businessCategory: 'civil',
    causeOfAction: '买卖合同纠纷', stage: '一审', ourParties: [{ name: '合成甲', aliases: [] }],
    opponentParties: [{ name: '合成乙', aliases: [] }] });
  const [output] = (await generate({ caseId, lawyerIds: [lawyer.id], caseType: 'civil', partyType: 'individual',
    feeType: 'fixed', feeAmount: '80000', feeDesc: '80000元', plaintiff: '合成甲', defendant: '合成乙',
    cause: '买卖合同纠纷', stage: '一审', court: '合成市人民法院', documentKinds: ['law_firm_letter'] })).files;
  const originalId = output.downloadUrl!.split('/')[3];
  const documentId = generate === generateRetainerDocuments ? originalId.replace('doc_retainer_', 'doc_') : originalId;
  if (documentId !== originalId) {
    sql.prepare('UPDATE documents SET id=? WHERE id=?').run(documentId, originalId);
    sql.prepare('UPDATE document_pages SET doc_id=? WHERE doc_id=?').run(documentId, originalId);
    sql.prepare('UPDATE template_generation_records SET output_files_json=replace(output_files_json,?,?) WHERE case_id=?')
      .run(originalId, documentId, caseId);
  }
  const base = '/api/documents/' + documentId;
  const prior = getDocument(documentId)!;
  const source = path.join(rootPath, prior.relPath);
  const register = '/api/cases/' + caseId + '/register-file';
  const bytes = await pack('第一次独立稿');
  reject();
  const failed = await (office
    ? app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: bytes,
      headers: { 'content-type': 'application/octet-stream', 'x-source-sha': prior.sha256 } })
    : app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '第一次独立稿', expectedSha: prior.sha256 } })
  ).finally(allow);
  assert.equal(failed.statusCode, 500);
  const { retainerEditReceipt } = failed.json();
  assert.ok(retainerEditReceipt, failed.body);
  assert.ok(!failed.body.includes(rootPath));
  const disk = fs.readFileSync(source);
  const body = { retainerEditReceipt, documentId, confirmed: true, previewOnly: true };
  const retry = (payload = body, url = register) => app.inject({ method: 'POST', url, payload });
  return { prior, documentId, rootPath, register, source, disk, base, body, retry };
}

test('M5-27、33 两版手续正文和格式编辑失败后仅手动补登记，本件可预览再保存，原批仍受限', async () => {
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const office of [false, true]) {
      const { prior, documentId, rootPath, source, disk, base, body, retry } = await failedEdit(office, generate);
      const files = () => fs.readdirSync(path.join(rootPath, '.litigation_index', 'word-backups'));
      const backup = files();
      const caseRow = () => sql.prepare('SELECT * FROM cases WHERE id=?').get(prior.caseId);
      const before = caseRow();
      const pages = getDocumentPages(documentId);
      for (const extra of [{ confirmed: false }, { retainerEditReceipt: null }, { documentId: 'doc_11112222' },
        { retainerEditReceipt: [body.retainerEditReceipt] }, { relPath: prior.relPath, retainerEditReceipt: '' }]) {
        assert.equal((await retry({ ...body, ...extra })).statusCode, 409);
      }
      assert.equal((await retry(body, '/api/cases/other/register-file')).statusCode, 409);
      reject();
      const failed = await retry().finally(allow);
      assert.equal(failed.statusCode, 500);
      assert.doesNotMatch(failed.body, /synthetic/);
      assert.deepEqual(getDocument(documentId), prior);
      assert.deepEqual(getDocumentPages(documentId), pages);
      const results = await Promise.all([retry(), retry()]);
      assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
      const current = results.find(r => r.statusCode === 200)!.json().document;
      assert.equal(current.id, documentId);
      assert.notEqual(current.sha256, prior.sha256);
      assert.deepEqual(files(), backup);
      assert.deepEqual(caseRow(), before);
      assert.deepEqual(fs.readFileSync(source), disk);
      assert.ok(getDocumentPages(documentId).some(p => p.text.includes('第一次独立稿')));
      assert.equal((await app.inject({ url: base + '/raw?download=1' })).statusCode, 409);
      assert.deepEqual((await app.inject({ url: base + '/docx-preview?currentSha=' + current.sha256 })).rawPayload, disk);
      assert.equal((await retry()).statusCode, 409);
      const saved = office
        ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: await pack('独立后稿'),
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': current.sha256 } })
        : await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '独立后稿', expectedSha: current.sha256 } });
      assert.equal(saved.statusCode, 200);
      assert.ok(getDocumentPages(documentId).some(p => p.text.includes('独立后稿')));
      assert.equal((await app.inject({ url: base + '/raw?download=1' })).statusCode, 409);
    }
  }
});

test('M5-27 条件登记不接手同字节换件、新稿、另一案或并发登记与人工页', async () => {
  for (const mode of ['identical', 'another', 'case', 'meta', 'pages']) {
    const { prior, documentId, rootPath, source, disk, retry } = await failedEdit(false);
    if (mode === 'identical') { fs.renameSync(source, source + '.saved'); fs.writeFileSync(source, disk); }
    if (mode === 'another') fs.writeFileSync(source, await pack('独立外稿'));
    if (mode === 'meta') sql.prepare('UPDATE documents SET summary=? WHERE id=?').run('并发信息', documentId);
    if (mode === 'pages') sql.prepare('INSERT OR REPLACE INTO document_pages (doc_id,case_id,page_number,text) VALUES (?,?,?,?)')
      .run(documentId, prior.caseId, 2, '人工页');
    if (mode === 'case') {
      const other = createNewCase({ caseName: '合成另一案' });
      fs.renameSync(rootPath, rootPath + '-hold');
      fs.renameSync(other.rootPath, rootPath);
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, disk);
    }
    const actual = fs.readFileSync(source);
    const index = getDocument(documentId);
    const pages = getDocumentPages(documentId);
    assert.equal((await retry()).statusCode, 409, mode);
    assert.deepEqual(getDocument(documentId), index);
    assert.deepEqual(getDocumentPages(documentId), pages);
    assert.deepEqual(fs.readFileSync(source), actual);
  }
});

test('M5-27 登记回执过期、解析结果不属于原保存稿或解析中被外部改写时不登记', async (t) => {
  const { retryRetainerEditIndex } = await import('../retainerEditRecovery.js');
  const { parseDocumentForUse } = await import('../documentAccess.js');
  for (const mode of ['expired', 'wrong-read', 'later-edit']) {
    const { prior, source, disk, body, retry } = await failedEdit(false);
    const pages = getDocumentPages(prior.id);
    let expected: Buffer = disk;
    if (mode === 'expired') {
      const future = Date.now() + 16 * 60_000;
      const now = t.mock.method(Date, 'now', () => future);
      try {
        const failed = await retry();
        assert.equal(failed.statusCode, 409);
        assert.match(failed.json().message, /失效.*核对/);
      } finally { now.mock.restore(); }
    } else {
      const external = await pack('外部稿');
      await assert.rejects(retryRetainerEditIndex(prior.caseId, body, async (use, options) => {
        const result = await parseDocumentForUse(use, options);
        if (mode === 'wrong-read') result.pages[0].text = '非本次编辑稿';
        else {
          expected = external;
          fs.writeFileSync(source, external);
        }
        return result;
      }), { code: 'RETAINER_EDIT_RECEIPT_STALE' });
    }
    assert.deepEqual(getDocument(prior.id), prior);
    assert.deepEqual(getDocumentPages(prior.id), pages);
    assert.deepEqual(fs.readFileSync(source), expected);
  }
});
