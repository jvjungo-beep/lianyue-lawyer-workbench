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
const { registerCaseFile } = await import('../wordEditor.js');
const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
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
async function letter(generate: typeof generateRetainerDocuments) {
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
  return { prior, documentId, rootPath, register, source, base };
}

test('M5-27、33 备份路径异常时两版手续的正文和格式保存不回传本机路径，不签发登记回执', async () => {
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    const { prior, documentId, rootPath, source, base } = await letter(generate);
    const backup = path.join(rootPath, '.litigation_index', 'word-backups');
    fs.writeFileSync(backup, '合成占位文件', { flag: 'wx' });
    const snapshot = () => ({
      source: fs.readFileSync(source), backup: fs.readFileSync(backup),
      doc: getDocument(documentId), pages: getDocumentPages(documentId),
      evidence: sql.prepare('SELECT * FROM retainer_download_evidence WHERE document_id=?').all(documentId),
      batches: sql.prepare('SELECT * FROM template_generation_records WHERE case_id=?').all(prior.caseId)
    });
    const before = snapshot();
    for (const office of [false, true]) {
      const response = office
        ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: await pack('独立格式稿'),
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': prior.sha256 } })
        : await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '独立正文稿', expectedSha: prior.sha256 } });
      assert.equal(response.statusCode, 500);
      assert.deepEqual(snapshot(), before);
      assert.ok(!response.body.includes(path.basename(rootPath)));
      assert.doesNotMatch(response.body, /word-backups|retainerEditReceipt|RETAINER_EDIT_|stack|已写入磁盘/);
      assert.match(response.json().message, /保存失败.*备份/);
    }
  }
});

test('M5-27、33 未先列批次时按明确原批链接脱敏，残缺或错摘摘要仍保护，另号链接与普通件保留原契约', async () => {
  const backup = (rootPath: string) => {
    fs.mkdirSync(path.join(rootPath, '.litigation_index'), { recursive: true });
    fs.writeFileSync(path.join(rootPath, '.litigation_index', 'word-backups'), '合成占位文件', { flag: 'wx' });
  };
  for (const variant of ['missing', 'bad', 'other']) {
    for (const source of ['sqlite', 'json']) {
      const { prior, documentId, rootPath, source: filePath, base } = await letter(generateRetainerDocuments);
      const row = sql.prepare('SELECT * FROM template_generation_records WHERE case_id=?').get(prior.caseId) as {
        id: string; case_id: string; output_files_json: string;
        template_snapshot_json: string; inputs_snapshot_json: string; created_at: string;
      };
      const output = (JSON.parse(row.output_files_json) as Array<Record<string, unknown>>)
        .find(item => item.relPath === prior.relPath)!;
      assert.ok(output);
      assert.equal(output.downloadUrl, '/api/documents/' + documentId + '/raw?download=1');
      const items = [variant === 'missing'
        ? { relPath: prior.relPath, downloadUrl: output.downloadUrl }
        : variant === 'bad'
          ? { ...output, sha256: 'bad' }
          : { ...output, downloadUrl: String(output.downloadUrl).replace(documentId, 'doc_ffffffff') }];
      if (source === 'sqlite') {
        sql.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?')
          .run(JSON.stringify(items), row.id);
      } else {
        sql.prepare("UPDATE template_generation_records SET output_files_json='[]' WHERE id=?").run(row.id);
        const dir = templateGenerationRecordsDir(rootPath);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'synth.json'), JSON.stringify({
          id: row.id, caseId: row.case_id,
          templateSnapshot: JSON.parse(row.template_snapshot_json),
          inputsSnapshot: JSON.parse(row.inputs_snapshot_json),
          outputFiles: items, createdAt: row.created_at
        }));
      }
      backup(rootPath);
      const backupPath = path.join(rootPath, '.litigation_index', 'word-backups');
      const snapshot = () => ({
        source: fs.readFileSync(filePath), backup: fs.readFileSync(backupPath),
        doc: getDocument(documentId), pages: getDocumentPages(documentId),
        batches: sql.prepare('SELECT * FROM template_generation_records WHERE case_id=? ORDER BY id').all(prior.caseId)
      });
      const before = snapshot();
      for (const office of [false, true]) {
        const response = office
          ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: await pack('独立格式稿'),
            headers: { 'content-type': 'application/octet-stream', 'x-source-sha': prior.sha256 } })
          : await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '独立正文稿', expectedSha: prior.sha256 } });
        assert.equal(response.statusCode, 500);
        assert.deepEqual(snapshot(), before);
        assert.ok(!response.body.includes('retainerEditReceipt'));
        if (variant === 'other') {
          // 明确指向另一号的原批链接不归本件；未归本件的普通错误保持原 Fastify 行为。
          assert.doesNotMatch(response.body, /手续文件保存失败/);
          assert.ok(response.body.includes(rootPath));
        } else {
          assert.ok(!response.body.includes(rootPath));
          assert.doesNotMatch(response.body, /word-backups|retainerEditReceipt|RETAINER_EDIT_|stack|已写入磁盘/);
          assert.equal(response.json().code, 'ENOTDIR');
          assert.match(response.json().message, /保存失败.*备份/);
        }
      }
    }
  }
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成普通对照案' + ++seq, businessCategory: 'civil',
    causeOfAction: '买卖合同纠纷', stage: '一审', ourParties: [{ name: '合成甲', aliases: [] }],
    opponentParties: [{ name: '合成乙', aliases: [] }] });
  const relPath = '普通/对照.docx';
  fs.mkdirSync(path.join(rootPath, '普通'), { recursive: true });
  fs.writeFileSync(path.join(rootPath, relPath), await pack('合成普通原件'));
  const { document } = await registerCaseFile(caseId, relPath, { previewOnly: true });
  backup(rootPath);
  const base = '/api/documents/' + document.id;
  for (const office of [false, true]) {
    const response = office
      ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: await pack('独立格式稿'),
        headers: { 'content-type': 'application/octet-stream', 'x-source-sha': document.sha256 } })
      : await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '独立正文稿', expectedSha: document.sha256 } });
    assert.equal(response.statusCode, 500);
    assert.equal(response.json().code, 'ENOTDIR');
    assert.ok(response.body.includes(rootPath));
    assert.doesNotMatch(response.body, /手续文件保存失败|retainerEditReceipt/);
  }
});

test('M5-27、33 手续保存的 409 冲突与 503 下载依据不可用保持原契约', async () => {
  const { rootPath, base } = await letter(generateRetainer342Documents);
  const conflict = await app.inject({ method: 'PUT', url: base + '/word-content',
    payload: { text: '独立正文稿', expectedSha: 'd'.repeat(64) } });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().code, 'DOCUMENT_CHANGED');
  assert.match(conflict.json().message, /已在别处修改/);
  assert.ok(!conflict.body.includes(rootPath));
  assert.ok(!conflict.body.includes('retainerEditReceipt'));

  const legacy = await letter(generateRetainerDocuments);
  const before = {
    source: fs.readFileSync(legacy.source),
    doc: getDocument(legacy.documentId),
    pages: getDocumentPages(legacy.documentId)
  };
  sql.prepare('INSERT INTO retainer_download_evidence(case_id, document_id, rel_path, sha256) VALUES (?,?,?,?)')
    .run(legacy.prior.caseId, legacy.documentId, legacy.prior.relPath, legacy.prior.sha256);
  sql.exec('PRAGMA query_only = ON');
  let unavailable;
  try {
    unavailable = await app.inject({ method: 'PUT', url: legacy.base + '/superdoc-file', payload: await pack('独立格式稿'),
      headers: { 'content-type': 'application/octet-stream', 'x-source-sha': legacy.prior.sha256 } });
  } finally {
    sql.exec('PRAGMA query_only = OFF');
  }
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().code, 'RETAINER_EVIDENCE_UNAVAILABLE');
  assert.match(unavailable.json().message, /下载依据/);
  assert.ok(!unavailable.body.includes(legacy.rootPath));
  assert.ok(!unavailable.body.includes('retainerEditReceipt'));
  assert.deepEqual(fs.readFileSync(legacy.source), before.source);
  assert.deepEqual(getDocument(legacy.documentId), before.doc);
  assert.deepEqual(getDocumentPages(legacy.documentId), before.pages);
});

async function failedEdit(office: boolean, generate = generateRetainerDocuments) {
  const { prior, documentId, rootPath, register, source, base } = await letter(generate);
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
